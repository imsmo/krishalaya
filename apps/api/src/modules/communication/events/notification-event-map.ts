// modules/communication/events/notification-event-map.ts · the bridge from a module's OUTBOX event type to a
// notification CATALOG event code + how to find the recipient(s) in the payload. Adding a notification for a new
// domain event = one row here + a catalog row (+ templates) — no code in the emitting module. recipientKeys are
// tried in order; every present (string) value becomes a recipient (deduped downstream). Keep this in sync with
// the seeded notification_events catalog (db/seeds). Only events with a catalog row + templates actually send.
export interface NotificationMapEntry {
  outboxType: string; eventCode: string; recipientKeys: string[];
  /** PC-56 STORE-4c · B2 — a payload key whose value, WHEN PRESENT, must be one of these for this row to notify (absent → notify). One outbox
   *  type can carry several things (`payments.payment_succeeded` is every capture: an order, a membership fee, a SaaS invoice, a premium);
   *  this row is the ORDER payment's notice, and the others already have their own (`memberships.payment_confirmed`, `saas.invoice_paid`). */
  onlyWhen?: { key: string; values: readonly string[] };
  /** PC-56 FOLLOW-14 F13-4 · A PERSON IS NEVER NOTIFIED OF THEIR OWN ACTION. A payload key naming the user who did the act; that user is
   *  removed from the recipients (absent / null → nobody is removed: a system act tells every recipient). */
  excludeKey?: string;
}

export const NOTIFICATION_EVENT_MAP: readonly NotificationMapEntry[] = [
  // PC-56 STORE-4c · B2 (founder D1): the buyer hears the order was PLACED — `orders.order_created` carries `buyerUserId` (order.entity.ts);
  // the catalogue row had existed since seed 0007 with no map row, so it never sent. In-app copy ×3 in seed core/0007 (0215 adds `inapp`).
  // A map row registers ONE more `DomainEventFanoutHandler` instance (the relay gate counts registry entries; the class-wide case covers it).
  { outboxType: 'orders.order_created',         eventCode: 'order.created',       recipientKeys: ['buyerUserId', 'userId'] },
  { outboxType: 'orders.order_confirmed',       eventCode: 'order.confirmed',     recipientKeys: ['buyerUserId', 'userId'] },
  { outboxType: 'orders.order_delivered',       eventCode: 'order.delivered',     recipientKeys: ['buyerUserId', 'userId'] },
  { outboxType: 'orders.order_completed',       eventCode: 'order.completed',     recipientKeys: ['sellerUserId', 'buyerUserId'] },
  { outboxType: 'offers.offer_accepted',        eventCode: 'offer.accepted',      recipientKeys: ['sellerUserId', 'buyerUserId', 'userId'] },
  { outboxType: 'requirements.quote_accepted',  eventCode: 'quote.accepted',      recipientKeys: ['sellerUserId', 'userId'] },
  { outboxType: 'logistics.shipment_delivered', eventCode: 'shipment.delivered',  recipientKeys: ['buyerUserId', 'userId'] },
  // PC-56 STORE-4c · B2 (founder D1, the gap 2c found): the capture's payload (payment.entity.ts `markCaptured`) carries `payerUserId` — never
  // `buyerUserId` or `userId` — so this row had never found a recipient and NO payment notice was ever sent. The payer is now a recipient key,
  // and the row notifies for an ORDER payment only (`referenceType = 'order'`; a payload without the key still notifies).
  { outboxType: 'payments.payment_succeeded',   eventCode: 'payment.success',   recipientKeys: ['buyerUserId', 'userId', 'payerUserId'], onlyWhen: { key: 'referenceType', values: ['order'] } },
  { outboxType: 'payments.dispute_refunded',    eventCode: 'dispute.refunded',    recipientKeys: ['buyerUserId', 'userId'] },
  { outboxType: 'disputes.dispute_opened',      eventCode: 'dispute.opened',      recipientKeys: ['sellerUserId', 'buyerUserId', 'userId'] },
  { outboxType: 'disputes.dispute_resolved',    eventCode: 'dispute.resolved',    recipientKeys: ['sellerUserId', 'buyerUserId', 'userId'] },
  { outboxType: 'comm.message_posted',          eventCode: 'chat.message_posted',  recipientKeys: ['recipientUserIds'] },
  // ---- Wave 4 engagement glue (API-W4-01) ----
  { outboxType: 'auctions.bidder_outbid',       eventCode: 'bid.outbid',           recipientKeys: ['previousBidderUserId'] },
  // P1-7: an auction closed → notify everyone who WATCHED it (fanout list travels as recipientUserIds).
  { outboxType: 'auctions.watchers_auction_ended', eventCode: 'auction.ended',     recipientKeys: ['recipientUserIds'] },
  // PC-56 TENANT-11a (F-10): the auction OUTCOMES reach the people they affect (catalogue 0186, copy in seed core/0007).
  // The winner learns they won (`bid.won` was catalogued in 0068 and never mapped); every bidder and the seller learn a
  // cancellation (with the tenant_admin's reason), a failed reserve, a lapse and a default.
  { outboxType: 'auctions.auction_won',            eventCode: 'bid.won',                recipientKeys: ['bidderUserId'] },
  { outboxType: 'auctions.auction_cancelled',      eventCode: 'auction.cancelled',      recipientKeys: ['recipientUserIds'] },
  { outboxType: 'auctions.auction_failed_reserve', eventCode: 'auction.failed_reserve', recipientKeys: ['recipientUserIds'] },
  { outboxType: 'auctions.auction_defaulted',      eventCode: 'auction.defaulted',      recipientKeys: ['recipientUserIds'] },
  { outboxType: 'auctions.auction_lapsed',         eventCode: 'auction.lapsed',         recipientKeys: ['recipientUserIds'] },
  // PC-56 TENANT-11b (F-24 / W164 #19): a worker is told when the job is confirmed — and that the wages are already set
  // aside — and when it is cancelled, with the reason the employer or the desk recorded (catalogue 0187, copy in seed 0007).
  { outboxType: 'labour.roster_confirmed',         eventCode: 'labour.roster_confirmed',  recipientKeys: ['recipientUserIds'] },
  { outboxType: 'labour.booking_cancelled',        eventCode: 'labour.booking_cancelled', recipientKeys: ['recipientUserIds'] },
  // PC-56 NOTIFY-1a (survey F-16) · `wage.paid` (critical, push + sms, SMS copy hi/gu in seed core/0007) had catalogue rows and NO map row, so
  // the spine could never send it. Mapped now. HONEST RESIDUAL: today's `labour.wages_paid` payloads name the booking (`bookingId`) or the
  // assignment's `workerId` (a worker_profiles id — NOT a user id), so this row finds a recipient only once the labour emitter carries the
  // worker's user id (`workerUserId`) or a `recipientUserIds` list; until then it is fail-closed (no recipient, nothing sent, nobody spammed).
  { outboxType: 'labour.wages_paid',               eventCode: 'wage.paid',                recipientKeys: ['workerUserId', 'recipientUserIds'] },
  // PC-56 TENANT-11c · every pledger hears what happened to the lot, in their language (W136 "every pledger hears it in their
  // language"). Recipients travel in the payload (`recipientUserIds`); the cancel reason is a per-language map (seed core/0022);
  // a settled notice is ONE event per member, carrying that member's own share. The nudge reaches non-pledgers who grow the crop.
  { outboxType: 'group_lot.deadline_extended',     eventCode: 'group_lot.deadline_extended', recipientKeys: ['recipientUserIds'] },
  { outboxType: 'group_lot.cancelled',             eventCode: 'group_lot.cancelled',         recipientKeys: ['recipientUserIds'] },
  { outboxType: 'group_lot.nudge',                 eventCode: 'group_lot.nudge',             recipientKeys: ['recipientUserIds'] },
  { outboxType: 'group_lot.settled',               eventCode: 'group_lot.settled',           recipientKeys: ['recipientUserIds'] },
  // PC-56 TENANT-11d · the buyer hears a pooled quote from member stock arrived (catalogue 0189, copy in seed 0007). Each
  // member's share was consented before the send; the buyer is the one recipient (`recipientUserIds`).
  { outboxType: 'requirement.group_quoted',        eventCode: 'requirement.group_quoted',    recipientKeys: ['recipientUserIds'] },
  // PC-56 TENANT-12 (F-5) · a regional weather advisory reaches the members whose parcels lie under it. The advisory push job
  // (land-soil-weather, registered) resolves the recipients — parcel owners under the alert's region, honouring weather_prefs'
  // severe-only — and the alert's name travels as a per-language map (seed core/0023). Copy in seed 0007 (push + in-app ×3).
  { outboxType: 'land.weather_advisory_active',    eventCode: 'weather.alert',               recipientKeys: ['recipientUserIds'] },
  { outboxType: 'land.weather_advisory_severe',    eventCode: 'weather.alert_severe',        recipientKeys: ['recipientUserIds'] },
  // PC-56 TENANT-13a (§B) · a webhook endpoint the delivery worker PAUSED (six failed attempts — the ladder 1m · 5m · 30m · 2h · 12h is
  // exhausted) or DISABLED (the target guard refused it at send time). The worker writes the event in the same transaction as the
  // pause; recipients travel in the payload: the developer contact when that address belongs to an active member of the tenant, and
  // whoever added the endpoint. Catalogue 0191, copy in seed core/0007 (email + in-app ×3).
  { outboxType: 'webhooks.endpoint_paused',          eventCode: 'webhooks.endpoint_paused',    recipientKeys: ['recipientUserIds'] },
  // PC-56 TENANT-13b (A1) · a trust-affecting cooperative setting (auto-confirm, approval, dispute window, cycle length, quorum, majority)
  // takes effect at the next midnight IST after a SECOND tenant_admin confirmed it, and every active member is told. The settings-apply
  // job writes the event in the same transaction that writes the value; recipients travel in the payload; the setting's name and both
  // values are per-language maps (seed core/0024). Catalogue 0192, copy in seed core/0007 (push + in-app ×3).
  { outboxType: 'tenancy.setting_effective',         eventCode: 'tenant.setting_effective',    recipientKeys: ['recipientUserIds'] },
  // PC-56 TENANT-SW-a (A3) · a tenant commission rule change (proposed, confirmed by a SECOND tenant_admin, ≥ 7 days' notice) takes effect
  // at its IST midnight; every active member is told — the apply job (13b's clock) writes the event in the transaction that marks the
  // proposal applied. `change` / `payer` are per-language maps (seed core/0025); `rate` and `effectiveFrom` are language-neutral.
  // Catalogue 0196, copy in seed core/0007 (push + in-app ×3).
  { outboxType: 'tenancy.commission_rule_effective', eventCode: 'tenant.commission_rule_effective', recipientKeys: ['recipientUserIds'] },
  // PC-56 TENANT-13d (A4) · a second tenant_admin confirmed a brand publish (or rollback): every active member gets ONE in-app note in their
  // language — "same organisation, new look" — so a new name and colours never read as a different organisation. The publish transaction
  // writes the event; recipients travel in the payload; `displayName` is the tenant's own published name (not translated). Catalogue 0194,
  // copy in seed core/0007 (in-app ×3).
  { outboxType: 'tenancy.brand_published',           eventCode: 'tenant.brand_published',      recipientKeys: ['recipientUserIds'] },
  // PC-56 TENANT-SW-b (A2) · W160 "Message (Gujarati)": the member desk's per-person message to ONE ambassador (the desk's words verbatim, the
  // wrapper in the ambassador's language). Catalogue 0198, copy in seed core/0007 (push + in-app ×3). Recipients travel in the payload.
  { outboxType: 'ambassadors.message',               eventCode: 'ambassador.message',          recipientKeys: ['recipientUserIds'] },
  // PC-56 TENANT-SW-d (C1) · W2619–W2625 "Book a setup call (free)": the requester's confirmation that the Krishalaya team has the request
  // and will call in the slot they chose (no calendar integration — said). `slotStart` / `slotEnd` are IST civil strings ("2026-10-12
  // 10:30"). Catalogue 0200, copy in seed core/0007 (push + in-app ×3). The admin realm's queue notice is SetupCallRequestedHandler.
  { outboxType: 'tenancy.setup_call_requested',      eventCode: 'tenant.setup_call_requested', recipientKeys: ['requestedBy'] },
  // PC-56 TENANT-SW-e · logistics ops (catalogue 0201, copy in seed core/0007: push + in-app × en/hi/gu, above the backfill). Recipients
  // travel in the payload. `logistics.slot_proposed`: the member is told the desk proposed windows (accept in the app, or via the link —
  // the code goes to their own phone). `logistics.cold_chain_breach`: written BY THE DATABASE when a breach opens (two consecutive device
  // readings out of band) to the operators on the cold-chain rules + the shipment's driver. `logistics.cold_chain_buyer_offer`: a shipment
  // breach out of range ≥ 15 minutes — the buyer's accept / accept-with-test / reject. `logistics.cold_chain_device_silent`: a logger
  // silent > 15 minutes — alerted, not called (no voice channel).
  { outboxType: 'logistics.slot_proposed',             eventCode: 'logistics.slot_proposed',             recipientKeys: ['recipientUserIds'] },
  { outboxType: 'logistics.cold_chain_breach',         eventCode: 'logistics.cold_chain_breach',         recipientKeys: ['recipientUserIds'] },
  { outboxType: 'logistics.cold_chain_buyer_offer',    eventCode: 'logistics.cold_chain_buyer_offer',    recipientKeys: ['recipientUserIds'] },
  { outboxType: 'logistics.cold_chain_device_silent',  eventCode: 'logistics.cold_chain_device_silent',  recipientKeys: ['recipientUserIds'] },
  // PC-56 TENANT-SW-f · a SCHEDULED report run is ready: the schedule's recipients (tenant users holding its roles, resolved at run time) are
  // told; the file itself stays behind the plane's permission and its 15-minute link (the notice carries no figure and no link).
  { outboxType: 'insights.report_ready',               eventCode: 'insights.report_ready',               recipientKeys: ['recipientUserIds'] },
  { outboxType: 'requirements.requirement_matched',  eventCode: 'requirement.matched',  recipientKeys: ['buyerUserId'] },
  { outboxType: 'requirements.requirement_reminder', eventCode: 'requirement.reminder', recipientKeys: ['buyerUserId'] },
  { outboxType: 'reviews.review_prompt',        eventCode: 'review.prompt',        recipientKeys: ['recipientUserIds'] },
  // PC-56 STORE-5a · B3 (founder D3 "one invite, one reminder"): the review-prompts clock (now registered — core/jobs/clock-cadence.ts) sends ONE
  // reminder a week after the invite while the window is open and nobody has reviewed the order (catalogue 0218, copy ×3 in seed core/0007).
  // A map row registers ONE more `DomainEventFanoutHandler` instance (the relay gate's class-wide case covers it).
  { outboxType: 'reviews.review_reminder',      eventCode: 'review.reminder',      recipientKeys: ['recipientUserIds'] },
  { outboxType: 'memberships.payment_confirmed', eventCode: 'payment.success',     recipientKeys: ['userId'] },
  // PC-56 FOLLOW-11 R-1 (FOLLOW-7 S-4): the lapse clock's two moves, ONE notice each to the member (catalogue 0269, copy ×3 in seed
  // core/0007). Only the clock emits them, and it is dark behind `membership_auto_lapse` (OFF), so nothing sends until it is ON.
  { outboxType: 'memberships.past_due',         eventCode: 'membership.past_due',  recipientKeys: ['userId'] },
  { outboxType: 'memberships.expired',          eventCode: 'membership.lapsed',    recipientKeys: ['userId'] },
  // PC-56 FOLLOW-13 T-3: the two FOLLOW-10b dark clocks' events now reach a person (catalogue 0270, push + in-app copy ×3 in seed core/0007).
  //   catalogue.batch_expiring — the batch's store owner (`sellerUserId`, added to the payload by ProductBatchService.flagExpiring). Only the
  //     `batch-expiry-alerts` clock emits it, dark behind `batch_expiry_alerts` (OFF).
  //   equipment.booking_cancelled — the renter and the machine's owner (added to the payload by EquipmentBooking.cancel). The
  //     `equipment-booking-confirm-timeout` clock (dark behind `equipment_booking_timeout`, OFF) emits it, and so does a person's own cancel,
  //     which needs the `equipment` module flag (OFF at launch).
  { outboxType: 'catalogue.batch_expiring',     eventCode: 'catalogue.batch_expiring',    recipientKeys: ['sellerUserId'] },
  // PC-56 FOLLOW-14 F13-4: the canceller is never told of their own cancel (`cancelledByUserId`, added by EquipmentBooking.cancel): the
  //   renter's cancel reaches the owner only, the owner's the renter only; the confirm-timeout clock (cancelledByUserId null) and an
  //   administrator who is neither party reach both.
  { outboxType: 'equipment.booking_cancelled',  eventCode: 'equipment.booking_cancelled', recipientKeys: ['renterUserId', 'ownerUserId'], excludeKey: 'cancelledByUserId' },
  // PC-56 FOLLOW-14 F13-3: a scheduled plan change reached its effective date (apps/worker pending-plan-change.job.ts, dark behind
  //   `plan_downgrade_apply`, OFF). The tenant's owners — its active, unsuspended tenant_admin holders — travel in the payload
  //   (`recipientUserIds`); the copy names the old plan, the new plan and the date, never a price (catalogue 0271, copy ×3 in seed core/0007).
  { outboxType: 'tenancy.plan_change_applied',  eventCode: 'tenant.plan_change_applied',  recipientKeys: ['recipientUserIds'] },
  // PC-55 A6 · ops alerting rides the SAME spine as everything else — no private channel for urgency.
  { outboxType: 'ops.alert_fired',              eventCode: 'ops.alert_fired',      recipientKeys: ['recipientUserIds'] },
  // PC-56 TENANT-6d-5 · **EVERY CRITICAL OPS ALERT WAS SILENT DURING SOMEBODY'S QUIET HOURS.** `resolveChannels()`
  // suppresses push, sms, whatsapp and ivr inside a recipient's quiet window unless the CATALOGUE event is `critical`,
  // and `ops.alert_fired` is catalogued `important` — one constant for every alert this platform raises. Severity lives
  // on the fired alert, so `severityFor()` was correctly calling a tank breaching five times or a sensor silent for two
  // days CRITICAL, and every one of those was held until morning while W170 promised *"alerts fire to the operator's
  // phone before the dairy loses a rupee"*. `OpsAlertService` now emits this type for a critical verdict and
  // `ops.alert_critical` is catalogued `critical` with `user_can_opt_out = false` (0165). Same recipients, same spine,
  // same rules — the difference is that this one is allowed to wake somebody, and a maintenance reminder still is not.
  { outboxType: 'ops.alert_fired_critical',     eventCode: 'ops.alert_critical',   recipientKeys: ['recipientUserIds'] },
  // PC-56 ADMIN-6b · **`payout.credited` WAS SEEDED IN 0068 AND NOTHING HAS EVER EMITTED IT.** W063 says "Farmer SMS
  // queued — celebratory Gujarati message sends on payout success"; W067's confirm dialog promises "farmers get the
  // celebratory SMS on success". `PayoutService.execute` writes `payments.payout_succeeded` — a DIFFERENT code, absent
  // from this map, consumed by no notification handler. So the money arrived and the platform said nothing.
  //
  // AND THE ROW ALONE WOULD NOT HAVE FIXED IT. The event's payload was `{ v: 1, payoutId, amountMinor }` — no user id,
  // so `DomainEventFanoutHandler` would have found no recipient and returned early, silently, exactly as it does for a
  // mapped event with a missing key. The payload is enriched in `payout.service.ts` in the same wave; a map row
  // pointing at a payload with no recipient is the shape of fix that looks done and changes nothing.
  { outboxType: 'payments.payout_succeeded',    eventCode: 'payout.credited',      recipientKeys: ['userId'] },
  // PC-56 FOLLOW-17b E-1: the payout-batch expiry clock (dark behind `payout_batch_expiry`, 0274) tells the batch's MAKER that nobody decided
  // it before its cut-off and that its payouts are back in the queue, unpaid (`makerUserId` = payout_batches.prepared_by). Catalogue 0274,
  // push + in-app copy × en/hi/gu in seed core/0007. A system act: nobody is excluded.
  { outboxType: 'payments.payout_batch_expired', eventCode: 'payout.batch_expired', recipientKeys: ['makerUserId'] },
  // PC-56 FOLLOW-18 D-1: the stall-release clock (dark behind `payout_batch_stall_release`, 0275) tells the batch's MAKER that N payouts that
  // were never sent left the approved batch, unpaid, and wait for the next batch. Catalogue 0275, push + in-app × en/hi/gu in seed core/0007.
  { outboxType: 'payments.payout_batch_items_released', eventCode: 'payout.batch_items_released', recipientKeys: ['makerUserId'] },
  // PC-56 FOLLOW-22 N-1 (F21-4): a loan disbursement or co-op payout that could not be completed posted NO wallet leg (FOLLOW-21), so its
  // OWNER must re-plan it. The settling transaction resolves the people as kv_app (domain/payout-settlement.ts OWNER_RECIPIENTS: a loan →
  // the tenant's live holders of `payout.approve` OR `loan.manage` (FOLLOW-23 N-1), once each; a co-op run → its live tenant_admins) into
  // `recipientUserIds`. FOLLOW-23 N-2 (0278): the notice cannot be muted (`user_can_opt_out = false`; resolveChannels ignores an opt-out). Catalogue 0277, push +
  // in-app × en/hi/gu in seed core/0007; no amount, no bank detail, no payee name ("a payee"). `onlyWhen` owner: an UNIDENTIFIED payout's
  // event (owner `platform_ops`) never notifies a tenant member — platform ops get the FOLLOW-19 audit signal instead. A system act.
  { outboxType: 'payments.payout_owner_replan',  eventCode: 'payout.owner_replan',  recipientKeys: ['recipientUserIds'], onlyWhen: { key: 'owner', values: ['tenant_lending_desk', 'coop_admin'] } },
  // PC-56 ADMIN-9b · **W008 CALLS TENANT VISIBILITY "THE POLICY" AND NOTHING EMITTED ANYTHING.** A platform operator
  // could open a farmer's account, read their invoices and their wallet statement, and the farmer was told nothing —
  // by any channel, ever. The grant, its audit row and this event are now one transaction, so a session cannot exist
  // without the notice being queued. `userId` is the IMPERSONATED user, and it is in the payload rather than assumed:
  // ADMIN-6b's finding was a map row pointing at a payload with no recipient, which looks fixed and changes nothing.
  { outboxType: 'impersonation.session_started', eventCode: 'impersonation.session_started', recipientKeys: ['userId'] },
  // PC-56 TENANT-6b-1 · **W168 PROMISES THE MEMBER IS TOLD, IN GUJARATI, AND NOTHING TOLD THEM ANYTHING.** The quality
  // desk's footer reads "Flag decisions are recorded · pour-level hold, never wallet freeze · member notified in
  // Gujarati" — and before this wave the flag was two columns on a pour: no review, no decision, no message, and the
  // pour was paid in the next bill anyway. Now a farmer whose morning pour is held learns it from their own phone in
  // their own language, and learns the outcome when it is decided. `userId` is the FARMER's, put into the payload by
  // `MilkQualityReview.open`/`decide` rather than assumed — ADMIN-6b's finding was a map row pointing at a payload with
  // no recipient, which looks like a fix and sends nothing.
  { outboxType: 'dairy.quality_flag_opened',    eventCode: 'dairy.quality_flag_opened',  recipientKeys: ['userId'] },
  { outboxType: 'dairy.quality_flag_decided',   eventCode: 'dairy.quality_flag_decided', recipientKeys: ['userId'] },
  // PC-56 TENANT-6c-2 · **W169'S SUBTITLE IS A PROMISE AND NOTHING KEPT IT.** *"Preview goes to every member in
  // Gujarati BEFORE money moves — surprises are for birthdays, not milk money."* No dairy BILL event was in this map at
  // all, so a member learned what they were being paid when the money landed, or not at all. `BillPreviewed` existed as
  // an event type since the module was built and was emitted by a transition that carried no recipient — the shape
  // ADMIN-6b named: a map row over a payload with no user id looks like a fix and sends nothing. `MilkBill.preview` now
  // puts the FARMER's userId and the figures the SMS interpolates into the payload.
  //
  // AND THE ROW ALONE STILL WOULD NOT HAVE SENT ANYTHING. Every template in
  // `db/seeds/core/0007_notification_events_templates.sql` had no `serving_version_id`, so 0122's send-time gate
  // resolved it to NULL and recorded `no_template` silently — 42 templates, including all ten of 6b-1's dairy quality
  // rows. Fixed in that seed file in the same wave; checked before writing this row rather than discovered when the
  // first cycle preview texted nobody.
  { outboxType: 'dairy.bill_previewed',         eventCode: 'dairy.bill_previewed',        recipientKeys: ['userId'] },
  { outboxType: 'dairy.bill_dispute_resolved',  eventCode: 'dairy.bill_dispute_resolved', recipientKeys: ['userId'] },
  // [PC-56 TENANT-6c-4] W169: *"Deductions above 25% of gross need the member's fresh consent, not just standing
  // instructions."* THE ONLY WAY A MEMBER LEARNS THEIR BILL IS WAITING ON THEM. A consent gate with no notification is
  // a bill that silently never pays, and the member would be told nothing while their money sat still.
  { outboxType: 'dairy.bill_deduction_consent_required', eventCode: 'dairy.bill_deduction_consent_required', recipientKeys: ['userId'] },
  // [PC-56 TENANT-6c-5] W169's *"not just standing instructions"* — the arrangement itself. A member must be told when
  // a routine deduction from their milk cheque STARTS and when it ENDS; an arrangement recorded silently is
  // indistinguishable from software helping itself, and the revocation notice is what makes "you can stop this" real.
  { outboxType: 'dairy.deduction_instruction_authorised', eventCode: 'dairy.deduction_instruction_authorised', recipientKeys: ['userId'] },
  { outboxType: 'dairy.deduction_instruction_revoked',    eventCode: 'dairy.deduction_instruction_revoked',    recipientKeys: ['userId'] },
  // PC-56 TENANT-1b-4 · W156: "the invite SMS says who added them and why, in their language, with a decline path". The
  // applier emits the FACT (a member was imported) and this row decides who hears about it — which is why the applier
  // needs no dependency on the communication module, and why an import in a module that does not import CommunicationModule
  // was a DI defect rather than a style preference. Templates and the event row are seeded by 0129, versioned so the
  // 0122 send-time gate resolves them.
  { outboxType: 'identity.member_imported',     eventCode: 'member.invited',       recipientKeys: ['userId'] },
  { outboxType: 'impersonation.session_ended',   eventCode: 'impersonation.session_ended',   recipientKeys: ['userId'] },
  // ---- PC-56 TENANT-4d-5 · THE BILLING NOTICES ----------------------------------------------------------------
  // **THIS FILE HAD NO TENANCY ROW OF ANY KIND, SO A TENANT HAD NEVER BEEN TOLD ANYTHING ABOUT ITS OWN BILL.** Not
  // that it was raised, not that it was paid, not that it was overdue, and — after 4d-4 built the grace window —
  // not that its service was inside a window that was about to close. W120's footnote promises "while we retry and
  // notify you"; W118 promises "at 90% of any limit you get a console + email notice". Seven tenancy outbox events
  // existed with zero subscribers, which is the event-with-no-subscriber defect at the largest scale this
  // programme has found it: the whole billing correspondence of the platform.
  //
  // THE RECIPIENT IS THE WAVE, NOT THESE ROWS — and this file already said so. ADMIN-6b's note above is the
  // precedent verbatim: "a map row pointing at a payload with no recipient is the shape of fix that looks done and
  // changes nothing." Every one of these seven payloads carried `tenantId` and no user id, so all seven rows would
  // have registered handlers that found no recipient and returned early, silently, for ever. `recipientUserIds` is
  // put there by `BillingNoticeService.enrich` (modules/tenancy), which resolves the holders of `tenant.settings`
  // — the SAME permission the billing console requires, so the people told about a bill are exactly the people who
  // can open it and pay it. See `domain/billing-notice.ts` for why a permission and not a role or a billing_email
  // column, and why the per-tenant `saas_billing_notifications` flag gates the RECIPIENT rather than the send.
  //
  // Catalog rows, declared variables, en/hi/gu templates AND their approved template_versions are seeded by
  // migration 0149 — all four, because 0122's send-time gate resolves through `serving_version_id` and a seeded
  // template with no approved version resolves to nothing and records `no_template` silently (0123 and 0129 both
  // hit that; 0149 checked before writing).
  { outboxType: 'tenancy.saas_invoice_issued',   eventCode: 'saas.invoice_issued',   recipientKeys: ['recipientUserIds'] },
  { outboxType: 'tenancy.saas_invoice_paid',     eventCode: 'saas.invoice_paid',     recipientKeys: ['recipientUserIds'] },
  { outboxType: 'tenancy.saas_invoice_overdue',  eventCode: 'saas.invoice_overdue',  recipientKeys: ['recipientUserIds'] },
  { outboxType: 'tenancy.subscription_grace_started', eventCode: 'saas.grace_started', recipientKeys: ['recipientUserIds'] },
  { outboxType: 'tenancy.subscription_renewed',  eventCode: 'saas.subscription_renewed', recipientKeys: ['recipientUserIds'] },
  { outboxType: 'tenancy.trial_ending',          eventCode: 'saas.trial_ending',     recipientKeys: ['recipientUserIds'] },
  { outboxType: 'tenancy.usage_limit_alert',     eventCode: 'saas.usage_limit_alert', recipientKeys: ['recipientUserIds'] },
  // ---- PC-56 TENANT-6d-8 · W170's ROUTE NOTICE ------------------------------------------------------------------
  // *"If ≥ 7.5°C by 16:00 → divert evening shift to Bhesan (route notice to 87 pourers, Gujarati voice)"*.
  //
  // THE FIRST DAIRY EVENTS IN THIS MAP WHOSE RECIPIENTS ARE A LIST. Every other dairy row above notifies ONE person
  // about their own milk, their own bill, their own arrangement. A diversion is one decision about eighty-seven
  // families, so `DairyDiversionService.queueNotice` resolves them from the route history AS OF THE DIVERTED DAY (not
  // today's membership rows — a member who moved away last week is not on tonight's list) and emits the ids in the
  // payload, CHUNKED, because the fan-out of one event runs inside one relay transaction.
  //
  // AND THE RETRACTION IS ITS OWN CODE. A signed diversion can be called off while no milk has been taken under it,
  // and until 6d-8 that was a silent state change: 87 families had been told to walk to Bhesan and nobody told them to
  // stay. Catalogued `critical` and unmutable exactly like the diversion, voice channel first.
  //
  // Both were only worth wiring AFTER TENANT-6d-7: before it, `fanout` resolved one language for the whole batch and
  // every one of these notices would have gone out in English while the canon says *"Gujarati voice"*.
  { outboxType: 'dairy.shift_diverted',           eventCode: 'dairy.shift_diverted',           recipientKeys: ['recipientUserIds'] },
  { outboxType: 'dairy.shift_diversion_cancelled', eventCode: 'dairy.shift_diversion_cancelled', recipientKeys: ['recipientUserIds'] },
  // PC-56 HOTFIX-12 (founder Q1-A, 2026-11-08) · "members are told in their own language when it is approved (push or in-app,
  // never SMS)". `MilkRateCardService.approve` emits this in the approval's transaction with `recipientUserIds` = the active members
  // whose milk the card prices, chunked like 6d-8. Catalogued by 0234 ('important', push + in-app); copy ×3 in seed core/0007.
  { outboxType: 'dairy.rate_card_approved',       eventCode: 'dairy.rate_card_approved',       recipientKeys: ['recipientUserIds'] },
  // PC-56 TENANT-6e-2 · W2553: *"you will find the file on the ready page"*. The export plane's worker emits this in the
  // same transaction that writes the receipt; `userId` is the REQUESTER and is in the payload (ADMIN-6b's lesson), and
  // `dataset` is a per-language map from seed 0017 so the Gujarati notice does not carry the code `dairy.insights`.
  { outboxType: 'exports.export_ready',           eventCode: 'exports.export_ready',           recipientKeys: ['userId'] },
  // PC-56 TENANT-7c · W414 *"Reminder cadence — 1 day, 1 hour, 10 min before"*. The education module's registered cadence
  // job claims each (class, offset) once and emits this with the REGISTERED members as `recipientUserIds` and the digits
  // the notice prints (`title`, `day`, `time` — the wall-clock the database resolved in the cooperative's zone). Catalogued
  // by 0172; templates en/hi/gu in seed 0007; guarded by tenant7c's render check.
  { outboxType: 'education.live_reminder',        eventCode: 'education.live_reminder',        recipientKeys: ['recipientUserIds'] },
  // PC-56 TENANT-9a · **W122: "you are notified either way, with reasons if rejected"; W121: "renewal reminders sent in
  // Gujarati" — and nothing told anybody anything (F-15).** The outbox events existed with no consumer and no catalogue
  // row. `notifyUserId` is the person the document is about, or the submitter of an ORGANISATION document, and it is put
  // in the payload by the entity / the jobs — ADMIN-6b's rule: a map row over a payload with no recipient sends nothing.
  { outboxType: 'identity.kyc_verified',        eventCode: 'kyc.approved',          recipientKeys: ['notifyUserId'] },
  { outboxType: 'identity.kyc_rejected',        eventCode: 'kyc.rejected',          recipientKeys: ['notifyUserId'] },
  { outboxType: 'identity.kyc_expiring',        eventCode: 'kyc.expiring',          recipientKeys: ['notifyUserId'] },
  { outboxType: 'identity.kyc_expired',         eventCode: 'kyc.expired',           recipientKeys: ['notifyUserId'] },
  // PC-56 DPDP-1 (0245): an erasure request whose cooling ended but which something still open blocks — the person is told ONCE per new
  // set of reasons (kv_dsr_erasure_block emits only on a change), and the deletion completes on its own when the blocker clears.
  { outboxType: 'identity.erasure_blocked',     eventCode: 'dsr.erasure_blocked',   recipientKeys: ['userId'] },
  // PC-56 TENANT-9b · **W198: "Notice in-app + SMS + voice call" and "results published to all members" — and opening or
  // closing a vote told nobody anything (F-15).** `recipientUserIds` is every active member of the cooperative, put in the
  // payload by `GovernanceService.transition` in the same transaction as the act (ADMIN-6b's rule: a row over a payload with
  // no recipient sends nothing). In-app + push; SMS and the voice call are named, not built (no DLT template, no voice
  // provider — TENANT-1e-Q3). `resolution.closing_soon` is NOT catalogued: the canon draws a notice before close, not a
  // closing reminder, and a catalogued event no producer emits is the defect class itself.
  { outboxType: 'governance.resolution_opened', eventCode: 'resolution.opened',     recipientKeys: ['recipientUserIds'] },
  { outboxType: 'governance.resolution_closed', eventCode: 'resolution.closed',     recipientKeys: ['recipientUserIds'] },
];
