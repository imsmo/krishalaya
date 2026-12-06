// apps/api/test/kv-relay/statements.js · PC-56 FOLLOW-6 N-5 — EVERY STATEMENT THE kv_relay JOBS RUN, as written in their files.
//
// kv_relay is BYPASSRLS, but its privileges are per table and per column (0079 revoked ALL on 62 tables). A job that runs a statement its
// role was never granted raises 42501, the runner catches it, and the act silently never happens — FOLLOW-6 found two such jobs dead in
// production (moderation notices, live-class reminders) and two more refused (M-1, N-3). This registry is the list the N-5 gate EXPLAINs
// as kv_relay (src/__tests__/follow6-kv-relay-grants.integration.spec.ts): a missing grant fails CI, not production.
//
// KEPT HONEST STATICALLY: follow6-kv-relay-registry.spec.ts (api unit) runs the tenant-guard rule over every file whose allow-list entry
// says kv_relay (./extract.js) and requires this file to list EXACTLY the statements found there, in source order. A job that gains a
// statement this file does not carry fails that unit spec.
//
// ENTRY SHAPES, per file, in source order:
//   '<src>'                         the statement as written (whitespace collapsed); its SQL is the literal itself, or the variants
//                                   extract.js resolves from same-file constants and `a ? b : c` branches.
//   { src, sql: [...] }             the SQL cannot be read from the source alone (built at run time); these are its real shapes.
//   { src, handoff: '…', follows }  not a statement: the kv_relay client handed on as a `{ query }` executor (TxContext adapter). Its
//                                   statements are the callee's, named in the note. FOLLOW-7 H-1: `follows` is the key, in ./callees.js,
//                                   of the function where that executor starts; the gate EXPLAINs every callee statement reachable from it.
//   { src, notExplainable: '…' }    a real statement EXPLAIN cannot express (a session setting, a CALL); listed with the reason. With
//     executes: '<routine>'         the gate checks kv_relay's EXECUTE on that routine instead (every overload of the name).
//   { src, ..., refused: [{ sql, why }] }   a KNOWN refusal: the gate asserts it IS refused (42501), so granting it changes this file.
//   { src, stopped: '…' }           a refusal STOPPED for the founder: pinned `it.skip` in the gate with this reason, visible, not hidden.
//                                   (PC-56 FOLLOW-10b: none is left in this file — M-1's plan-change UPDATE is granted by 0267 and EXPLAINed
//                                   like any statement; the job now reads `plan_downgrade_apply` first and runs nothing else while it is OFF.)
// Transaction control (BEGIN / COMMIT / ROLLBACK / SAVEPOINT) is listed like any statement and skipped by the gate by rule: no table.
'use strict';

module.exports = {
  "apps/api/src/core/bulk/jobs/process-pending.job.ts": [
    "`SELECT id, tenant_id FROM bulk_import_jobs WHERE status = 'pending' AND deleted_at IS NULL ORDER BY created_at ASC LIMIT $1 FOR UPDATE SKIP LOCKED`",
  ],
  "apps/api/src/core/exports-plane/export-job.repository.ts": [
    "`SELECT id, tenant_id FROM tenant_export_jobs WHERE status='queued' AND deleted_at IS NULL ORDER BY queued_at ASC, id ASC LIMIT 1`",
    "`SELECT id, tenant_id FROM tenant_export_jobs WHERE status='running' AND deleted_at IS NULL AND started_at < now() - ($1::int * interval '1 millisecond') ORDER BY started_at ASC LIMIT $2`",
    "`SELECT id, tenant_id FROM tenant_export_jobs WHERE status='ready' AND deleted_at IS NULL AND expires_at <= now() ORDER BY expires_at ASC LIMIT $1`",
  ],
  "apps/api/src/core/jobs/jobs.runner.ts": [
    "'SELECT pg_try_advisory_lock($1) AS ok'",
    "'SELECT pg_advisory_unlock($1)'",
  ],
  "apps/api/src/core/media/image-processing.job.ts": [
    "'BEGIN'",
    { src: "sql", handoff: "TxContext adapter over the kv_relay client, handed to MediaRepository.claimUnstrippedImages: those statements are the callee's, not this file's", follows: "apps/api/src/core/media/image-processing.job.ts#ImageProcessingJob.run(tx)" },
    "'COMMIT'",
    "'ROLLBACK'",
  ],
  "apps/api/src/core/outbox/outbox.dispatcher.ts": [
    "'BEGIN'",
    { src: "claimSql", sql: ["SELECT id, tenant_id, aggregate_type, aggregate_id, event_type, payload FROM outbox_events WHERE status='pending' ORDER BY id FOR UPDATE SKIP LOCKED LIMIT 1","SELECT id, tenant_id, aggregate_type, aggregate_id, event_type, payload FROM outbox_events WHERE id=$1 AND status='pending' FOR UPDATE SKIP LOCKED"], note: "claimAndProcess(claimSql) — its two callers in this file, relayOne and relayById" },
    "'ROLLBACK'",
    "`SELECT set_config('app.tenant_id', $1, true)`",
    { src: "sql", handoff: "TxContext adapter over the kv_relay client, handed to every registered outbox handler (the HOTFIX-2 relay-handlers-as-kv-relay gate dispatches each one as kv_relay): those statements are the callee's, not this file's", follows: "apps/api/src/core/outbox/outbox.dispatcher.ts#OutboxDispatcher.claimAndProcess(tx)" },
    "`UPDATE outbox_events SET status='published', published_at=now() WHERE id=$1`",
    "'COMMIT'",
    "'ROLLBACK'",
    "`UPDATE outbox_events SET status='failed' WHERE id=$1`",
  ],
  "apps/api/src/core/search/jobs/reindex.job.ts": [
    { src: "sql", sql: ["SELECT * FROM listings WHERE status = 'published' AND visibility IN ('public','cross_tenant') AND deleted_at IS NULL AND (created_at > $1 OR (created_at = $1 AND id > $2)) ORDER BY created_at ASC, id ASC LIMIT 500","SELECT * FROM products WHERE is_active AND deleted_at IS NULL AND (created_at > $1 OR (created_at = $1 AND id > $2)) ORDER BY created_at ASC, id ASC LIMIT 500"], note: "built per index definition (listings.index, products.index) with the keyset cursor" },
  ],
  "apps/api/src/modules/ai-governance/jobs/drift-watch.job.ts": [
    "`WITH drift AS ( SELECT i.model_id, count(*) AS n, count(*) FILTER (WHERE i.was_overridden) AS overridden FROM ai_inferences i WHERE i.created_at >= now() - interval '1 day' GROUP BY i.model_id HAVING count(*) >= $2 AND (count(*) FILTER (WHERE i.was_overridden))::numeric / count(*) >= $3 ), latest AS ( SELECT DISTINCT ON (i.model_id) i.id, i.created_at, i.tenant_id, i.model_id FROM ai_inferences i JOIN drift d ON d.model_id = i.model_id WHERE i.created_at >= now() - interval '1 day' ORDER BY i.model_id, i.created_at DESC, i.id DESC ) INSERT INTO ai_review_queue (tenant_id, inference_id, inference_created_at, queue_kind, priority, status) SELECT l.tenant_id, l.id, l.created_at, 'drift', 20, 'pending' FROM latest l WHERE NOT EXISTS (SELECT 1 FROM ai_review_queue q WHERE q.inference_id = l.id AND q.queue_kind = 'drift') LIMIT $1 RETURNING id`",
  ],
  "apps/api/src/modules/ai-governance/jobs/fairness-audit-monthly.job.ts": [
    "`UPDATE ai_models m SET fairness_audit = sub.audit, updated_at = now() FROM ( SELECT i.model_id, jsonb_build_object( 'window', '30d', 'generatedAt', now(), 'total', count(*), 'overridden', count(*) FILTER (WHERE i.was_overridden), 'lowConfidence', count(*) FILTER (WHERE i.confidence IS NOT NULL AND i.confidence < 0.5), 'overrideRate', round((count(*) FILTER (WHERE i.was_overridden))::numeric / greatest(count(*), 1), 4) ) AS audit FROM ai_inferences i WHERE i.created_at >= now() - interval '30 days' GROUP BY i.model_id ) sub WHERE m.id = sub.model_id AND m.deleted_at IS NULL`",
  ],
  "apps/api/src/modules/ai-governance/jobs/moderation-notice-delivery.cadence-job.ts": [
    "`SELECT id FROM moderation_action_notices WHERE status IN ('queued', 'failed') AND deleted_at IS NULL AND attempts < $2 ORDER BY queued_at LIMIT $1`",
    "'BEGIN'",
    "`SELECT m.id, m.tenant_id, m.order_id, m.report_id, m.recipient_kind, m.recipient_user_id, m.body, m.language_code, m.appeal_path, m.idempotency_key, m.attempts, CASE WHEN m.order_id IS NULL THEN NULL WHEN EXISTS (SELECT 1 FROM listing_moderation_orders o JOIN listing_moderation_orders later ON later.listing_id = o.listing_id AND (later.created_at, later.id) > (o.created_at, o.id) WHERE o.id = m.order_id) THEN 'a later moderation order on the same listing superseded this decision before it was delivered' WHEN EXISTS (SELECT 1 FROM listing_moderation_orders o JOIN appeals a ON a.subject_ref = 'listing:' || o.listing_id::text AND a.subject_action = 'listing_removed' AND a.status = 'overturned' AND a.decided_at > o.created_at AND a.deleted_at IS NULL WHERE o.id = m.order_id AND o.action = 'remove') THEN 'the removal was overturned on appeal before this notice was delivered' END AS reversed FROM moderation_action_notices m WHERE m.id = $1 AND m.status IN ('queued', 'failed') AND m.deleted_at IS NULL FOR UPDATE OF m SKIP LOCKED`",
    "'ROLLBACK'",
    "`UPDATE moderation_action_notices SET attempts = attempts + 1, updated_at = now() WHERE id = $1`",
    "'COMMIT'",
    "`SELECT set_config('app.tenant_id', $1, true)`",
    { src: "sql", handoff: "TxContext adapter over the kv_relay client, handed to NotificationService.fanout (the notification spine; exercised as kv_relay by follow6-moderation-notice-relay.integration.spec.ts): those statements are the callee's, not this file's", follows: "apps/api/src/modules/ai-governance/jobs/moderation-notice-delivery.cadence-job.ts#ModerationNoticeDeliveryCadenceJob.run(tx)" },
    "'COMMIT'",
    "'ROLLBACK'",
    "`UPDATE moderation_action_notices SET attempts = attempts + 1, status = CASE WHEN attempts + 1 >= $2 THEN 'failed' ELSE status END, settled_at = CASE WHEN attempts + 1 >= $2 THEN now() ELSE settled_at END, detail = $3, updated_at = now() WHERE id = $1`",
    "`UPDATE moderation_action_notices SET status = $2::varchar, detail = $3, settled_at = now(), notification_event_code = CASE WHEN $2::varchar = 'delivered' THEN $4 ELSE notification_event_code END, updated_at = now() WHERE id = $1`",
  ],
  "apps/api/src/modules/ambassadors/jobs/payout-run.job.ts": [
    "`SELECT id FROM tenants WHERE deleted_at IS NULL ${only ? 'AND id = ANY($1::uuid[])' : ''} ORDER BY id`",
  ],
  "apps/api/src/modules/auctions/repositories/auction.repository.ts": [
    "`SELECT DISTINCT tenant_id FROM auctions WHERE status::text = ANY($1::text[]) LIMIT $2`",
  ],
  "apps/api/src/modules/catalogue/jobs/batch-expiry-alerts.job.ts": [
    "'BEGIN'",
    { src: "sql", handoff: "TxContext adapter over the kv_relay client, handed to ProductBatchRepository.findExpiringSoon: those statements are the callee's, not this file's", follows: "apps/api/src/modules/catalogue/jobs/batch-expiry-alerts.job.ts#BatchExpiryAlertsJob.run(tx)" },
    "'COMMIT'",
    "'ROLLBACK'",
  ],
  "apps/api/src/modules/catalogue/jobs/certificate-expiry-alerts.job.ts": [
    "'BEGIN'",
    { src: "sql", handoff: "TxContext adapter over the kv_relay client, handed to the certificate repository's findDueToExpire: those statements are the callee's, not this file's", follows: "apps/api/src/modules/catalogue/jobs/certificate-expiry-alerts.job.ts#CertificateExpiryAlertsJob.run(tx)" },
    "'COMMIT'",
    "'ROLLBACK'",
  ],
  "apps/api/src/modules/communication/jobs/broadcast-schedule.cadence-job.ts": [
    "'BEGIN'",
    "`SELECT set_config('app.tenant_id', $1, true)`",
    { src: "sql", handoff: "TxContext adapter over the kv_relay client, handed to BroadcastRepository.claimDue and the broadcast send path: those statements are the callee's, not this file's", follows: "apps/api/src/modules/communication/jobs/broadcast-schedule.cadence-job.ts#BroadcastScheduleCadenceJob.tick(tx)" },
    "'ROLLBACK'",
    "'COMMIT'",
    "'COMMIT'",
    "'ROLLBACK'",
  ],
  "apps/api/src/modules/communication/jobs/held-release.cadence-job.ts": [
    "'BEGIN'",
    "`SELECT set_config('app.tenant_id', $1, true)`",
    { src: "sql", handoff: "TxContext adapter over the kv_relay client, handed to NotificationRepository.claimHeld and NotificationService.releaseHeld (tenant8b drives this job as kv_relay): those statements are the callee's, not this file's", follows: "apps/api/src/modules/communication/jobs/held-release.cadence-job.ts#HeldReleaseCadenceJob.tick(tx)" },
    "'ROLLBACK'",
    "'COMMIT'",
    "'ROLLBACK'",
  ],
  "apps/api/src/modules/communication/jobs/notification-dispatch.cadence-job.ts": [
    "'BEGIN'",
    "`SELECT set_config('app.tenant_id', $1, true)`",
    { src: "sql", handoff: "TxContext adapter over the kv_relay client, handed to the dispatch claim and send path (notify1b / notify1c drive this job as kv_relay): those statements are the callee's, not this file's", follows: "apps/api/src/modules/communication/jobs/notification-dispatch.cadence-job.ts#NotificationDispatchCadenceJob.inTx(tx)" },
    "'COMMIT'",
    "'ROLLBACK'",
  ],
  "apps/api/src/modules/communication/repositories/broadcast.repository.ts": [
    "`SELECT id, tenant_id FROM tenant_broadcasts WHERE status='scheduled' AND scheduled_at <= $1 AND deleted_at IS NULL ORDER BY scheduled_at, id LIMIT $2`",
  ],
  "apps/api/src/modules/communication/repositories/notification.repository.ts": [
    "`SELECT id, created_at, tenant_id FROM notifications WHERE next_attempt_at IS NOT NULL AND next_attempt_at <= $1 AND status IN ('queued', 'failed') AND created_at >= $1::timestamptz - make_interval(days => ${DISPATCH_LOOKBACK_DAYS}) AND created_at < ${NOT_FUTURE} ORDER BY next_attempt_at, created_at LIMIT $2`",
    "`SELECT id, created_at, tenant_id FROM notifications WHERE status = 'suppressed' AND suppressed_reason = 'quiet_hours' AND held_until <= $1 AND created_at >= $1::timestamptz - make_interval(days => ${HOLD_LOOKBACK_DAYS}) AND created_at < ${NOT_FUTURE} ORDER BY held_until, created_at LIMIT $2`",
  ],
  "apps/api/src/modules/dairy/jobs/d2c-delivery-runs.cadence-job.ts": [
    "`SELECT id FROM tenants WHERE status IN ${LIVE_TENANT_STATUSES_SQL} AND deleted_at IS NULL`",
  ],
  "apps/api/src/modules/dairy/jobs/dairy-cycle-close.cadence-job.ts": [
    "`SELECT t.id FROM tenants t WHERE t.status IN ${LIVE_TENANT_STATUSES_SQL} AND t.deleted_at IS NULL AND EXISTS (SELECT 1 FROM dairy_memberships m WHERE m.tenant_id = t.id AND m.is_active = true AND m.deleted_at IS NULL) ORDER BY t.id`",
  ],
  "apps/api/src/modules/disputes/jobs/seller-response-timeout.job.ts": [
    "'BEGIN'",
    "`UPDATE disputes SET status='under_review', updated_at=now() WHERE id IN ( SELECT id FROM disputes WHERE status='open' AND seller_respond_by IS NOT NULL AND seller_respond_by < now() ORDER BY seller_respond_by ASC FOR UPDATE SKIP LOCKED LIMIT $1) RETURNING id, tenant_id, order_id`",
    "`INSERT INTO outbox_events (tenant_id, aggregate_type, aggregate_id, event_type, payload) VALUES ($1,'dispute',$2,$3,$4::jsonb)`",
    "'COMMIT'",
    "'ROLLBACK'",
  ],
  "apps/api/src/modules/disputes/jobs/sla-escalation.job.ts": [
    "'BEGIN'",
    "`UPDATE disputes SET status='escalated', updated_at=now() WHERE id IN ( SELECT id FROM disputes WHERE status IN ('open','seller_responded','under_review') AND sla_due_at IS NOT NULL AND sla_due_at < now() ORDER BY sla_due_at ASC FOR UPDATE SKIP LOCKED LIMIT $1) RETURNING id, tenant_id, order_id`",
    "`INSERT INTO outbox_events (tenant_id, aggregate_type, aggregate_id, event_type, payload) VALUES ($1,'dispute',$2,$3,$4::jsonb)`",
    "'COMMIT'",
    "'ROLLBACK'",
  ],
  "apps/api/src/modules/education/repositories/live-session.repository.ts": [
    "`SELECT s.id, s.tenant_id, s.title, s.scheduled_at, to_char(s.scheduled_at AT TIME ZONE co.timezone, 'YYYY-MM-DD') AS local_date, to_char(s.scheduled_at AT TIME ZONE co.timezone, 'HH24:MI') AS local_time, COALESCE(ts.value, d.default_value) AS offsets, COALESCE((SELECT array_agg(k.kind) FROM live_class_reminders k WHERE k.session_id = s.id), '{}') AS sent FROM live_sessions s JOIN tenants t ON t.id = s.tenant_id JOIN countries co ON co.code = t.country_code CROSS JOIN setting_definitions d LEFT JOIN tenant_settings ts ON ts.key = d.key AND ts.tenant_id = s.tenant_id WHERE d.key = 'education.live_reminder_offsets_mins' AND s.status = 'scheduled' AND s.remind AND s.deleted_at IS NULL AND s.scheduled_at > $1 AND s.scheduled_at <= $1::timestamptz + interval '30 days' ORDER BY s.scheduled_at LIMIT 500`",
  ],
  "apps/api/src/modules/education/services/live-session.service.ts": [
    "'BEGIN'",
    "`INSERT INTO live_class_reminders (tenant_id, session_id, kind, recipients) VALUES ($1,$2,$3,0) ON CONFLICT (session_id, kind) DO NOTHING RETURNING id`",
    "'ROLLBACK'",
    "`SELECT user_id FROM live_session_registrations WHERE session_id=$1`",
    { src: "client.query.bind(client)", sql: ["INSERT INTO outbox_events (tenant_id, aggregate_type, aggregate_id, event_type, payload) VALUES ($1, $2, $3, $4, $5::jsonb)"], note: "the bound client is handed to PgOutboxWriter.write, whose one statement this is (outbox.writer.pg.ts)" },
    "`UPDATE live_class_reminders SET recipients=$2 WHERE id=$1`",
    "'COMMIT'",
    "'ROLLBACK'",
  ],
  "apps/api/src/modules/equipment/jobs/booking-confirm-timeout.job.ts": [
    "'BEGIN'",
    { src: "sql", handoff: "TxContext adapter over the kv_relay client, handed to EquipmentBookingRepository.findDueToTimeout: those statements are the callee's, not this file's", follows: "apps/api/src/modules/equipment/jobs/booking-confirm-timeout.job.ts#BookingConfirmTimeoutJob.run(tx)" },
    "'COMMIT'",
    "'ROLLBACK'",
  ],
  "apps/api/src/modules/group-lots/repositories/group-lot.repository.ts": [
    "`SELECT DISTINCT tenant_id FROM group_lots WHERE status = 'pledging' AND pledge_deadline < $1 AND deleted_at IS NULL LIMIT $2`",
  ],
  "apps/api/src/modules/identity/jobs/bank-validation-poll.job.ts": [
    "`SELECT id FROM tenants WHERE deleted_at IS NULL ORDER BY id`",
  ],
  "apps/api/src/modules/identity/jobs/desk-proposals-expiry.job.ts": [
    "`SELECT id FROM tenants WHERE deleted_at IS NULL ORDER BY id`",
  ],
  "apps/api/src/modules/identity/jobs/kyc-claims-expiry.job.ts": [
    "`SELECT id FROM tenants WHERE deleted_at IS NULL ${only ? 'AND id = ANY($1::uuid[])' : ''} ORDER BY id`",
  ],
  "apps/api/src/modules/identity/jobs/kyc-document-expiry.cadence-job.ts": [
    "`SELECT id FROM tenants WHERE status IN ('trial','active','grace') AND deleted_at IS NULL`",
  ],
  "apps/api/src/modules/identity/jobs/kyc-expiry-reminders.cadence-job.ts": [
    "`SELECT id FROM tenants WHERE status IN ${LIVE_TENANT_STATUSES_SQL} AND deleted_at IS NULL`",
  ],
  "apps/api/src/modules/identity/jobs/payout-provider-forget.job.ts": [
    "`SELECT id, request_id, fund_account_ref, attempts FROM payout_provider_erasures WHERE status = 'pending' AND provider_code = $1 AND next_attempt_at <= now() ORDER BY next_attempt_at, id LIMIT ${PAYOUT_FORGET_BATCH}`",
    "`UPDATE payout_provider_erasures SET attempts = $2, last_error = $3, next_attempt_at = now() + make_interval(secs => $4) WHERE id = $1 AND status = 'pending'`",
    "`UPDATE payout_provider_erasures SET status = $2, fund_account_ref = NULL, resolved_at = now(), attempts = attempts + 1, last_error = $3 WHERE id = $1 AND status = 'pending'`",
    "`SELECT kv_payout_forget_close($1) AS closed`",
  ],
  "apps/api/src/modules/insights/jobs/insights.jobs.ts": [
    "only?.length ? `${LIVE_TENANTS} AND id = ANY($1::uuid[]) ORDER BY id` : `${LIVE_TENANTS} ORDER BY id`",
  ],
  "apps/api/src/modules/labour/jobs/wage-run.job.ts": [
    "`SELECT id FROM tenants WHERE deleted_at IS NULL ${only ? 'AND id = ANY($1::uuid[])' : ''} ORDER BY id`",
  ],
  "apps/api/src/modules/labour/repositories/labour-booking.repository.ts": [
    "`SELECT id FROM tenants WHERE deleted_at IS NULL ORDER BY id`",
  ],
  "apps/api/src/modules/land-soil-weather/jobs/weather-advisory-push.job.ts": [
    "`SELECT id FROM tenants WHERE deleted_at IS NULL ORDER BY id`",
  ],
  "apps/api/src/modules/logistics/jobs/logistics-ops.jobs.ts": [
    "only?.length ? `${LIVE_TENANTS} AND id = ANY($1::uuid[]) ORDER BY id` : `${LIVE_TENANTS} ORDER BY id`",
    "only?.length ? `${LIVE_TENANTS} AND id = ANY($1::uuid[]) ORDER BY id` : `${LIVE_TENANTS} ORDER BY id`",
  ],
  "apps/api/src/modules/logistics/jobs/ops-alerts.cadence-job.ts": [
    "`SELECT id FROM tenants WHERE status IN ${LIVE_TENANT_STATUSES_SQL} AND deleted_at IS NULL`",
  ],
  "apps/api/src/modules/logistics/jobs/rc-expiry-parking.job.ts": [
    { src: "sql", handoff: "TxContext adapter over the kv_relay client, handed to VehicleRepository.rcInvalidActive: those statements are the callee's, not this file's", follows: "apps/api/src/modules/logistics/jobs/rc-expiry-parking.job.ts#RcExpiryParkingJob.run(exec)" },
    "'BEGIN'",
    "'ROLLBACK'",
    "`INSERT INTO outbox_events (tenant_id, aggregate_type, aggregate_id, event_type, payload) VALUES ($1,'vehicle',$2,$3,$4::jsonb)`",
    "`INSERT INTO audit_log (tenant_id, actor_user_id, actor_role, action, entity_type, entity_id, old_value, new_value) VALUES ($1, NULL, 'system', 'logistics.vehicle_parked_rc_invalid', 'vehicle', $2, $3::jsonb, $4::jsonb)`",
    "'COMMIT'",
    "'ROLLBACK'",
  ],
  "apps/api/src/modules/logistics/jobs/village-run-consolidation.job.ts": [
    "'BEGIN'",
    "`SELECT 1 FROM ops_job_runs WHERE job_code=$1 AND status='completed' AND detail->>'runDate'=$2 LIMIT 1`",
    "'ROLLBACK'",
    { src: "sql", handoff: "TxContext adapter over the kv_relay client, handed to the village-run repository's findActiveByWeekday: those statements are the callee's, not this file's", follows: "apps/api/src/modules/logistics/jobs/village-run-consolidation.job.ts#VillageRunConsolidationJob.run(exec)" },
    "`INSERT INTO outbox_events (tenant_id, aggregate_type, aggregate_id, event_type, payload) VALUES ($1,'delivery_route',$2,$3,$4::jsonb)`",
    "`INSERT INTO ops_job_runs (job_code, status, detail, finished_at) VALUES ($1,'completed',$2::jsonb, now())`",
    "'COMMIT'",
    "'ROLLBACK'",
  ],
  "apps/api/src/modules/logistics/services/pod-review.service.ts": [
    "`SELECT id FROM tenants WHERE status IN ('trial','active','grace') AND deleted_at IS NULL ORDER BY id`",
  ],
  "apps/api/src/modules/memberships/jobs/agm-pack-render.job.ts": [
    "`SELECT id FROM tenants WHERE deleted_at IS NULL ${only ? 'AND id = ANY($1::uuid[])' : ''} ORDER BY id`",
  ],
  "apps/api/src/modules/memberships/jobs/membership-renewals.job.ts": [
    "'BEGIN'",
    { src: "sql", handoff: "TxContext adapter over the kv_relay client, handed to UserMembershipRepository.findDueForLapse (FOLLOW-11 R-1, behind membership_auto_lapse): those statements are the callee's, not this file's", follows: "apps/api/src/modules/memberships/jobs/membership-renewals.job.ts#MembershipRenewalsJob.run(tx)" },
    "'COMMIT'",
    "'ROLLBACK'",
  ],
  "apps/api/src/modules/memberships/jobs/register-import-apply.job.ts": [
    "`SELECT id FROM tenants WHERE deleted_at IS NULL ${only ? 'AND id = ANY($1::uuid[])' : ''} ORDER BY id`",
  ],
  "apps/api/src/modules/offers/repositories/listing-offer.repository.ts": [
    "`SELECT id FROM tenants WHERE deleted_at IS NULL ORDER BY id`",
  ],
  "apps/api/src/modules/orders/repositories/order.repository.ts": [
    { src: "`SELECT DISTINCT tenant_id FROM orders WHERE status = ANY($1) AND ${deadlineCol} IS NOT NULL AND ${deadlineCol} < $2 AND NOT (source = ANY($3::text[]))${onlyPaidOnline ? ` AND ${PLACED_AWAITING_PAYMENT}` : ''} AND created_at > now() - interval '60 days' LIMIT $4`", sql: ["SELECT DISTINCT tenant_id FROM orders WHERE status = ANY($1) AND acceptance_deadline IS NOT NULL AND acceptance_deadline < $2 AND NOT (source = ANY($3::text[])) AND created_at > now() - interval '60 days' LIMIT $4","SELECT DISTINCT tenant_id FROM orders WHERE status = ANY($1) AND quality_window_ends IS NOT NULL AND quality_window_ends < $2 AND NOT (source = ANY($3::text[])) AND EXISTS (SELECT 1 FROM order_events pe WHERE pe.tenant_id = orders.tenant_id AND pe.order_id = orders.id AND pe.created_at >= orders.created_at - interval '5 seconds' AND pe.from_status IS NULL AND pe.to_status = 'payment_pending') AND created_at > now() - interval '60 days' LIMIT $4"], note: "tenantsWithDue: seller-confirm-timeout (acceptance_deadline) and auto-complete-quality-window (quality_window_ends, paid online)" },
  ],
  "apps/api/src/modules/payments/jobs/payout-batch-expiry.job.ts": [
    "'BEGIN'",
    { src: "sql", handoff: "TxContext adapter over the kv_relay client, handed to PayoutBatchRepository.findDueForExpiry (FOLLOW-17b E-1, behind payout_batch_expiry; MONEY-ADJACENT, read only): those statements are the callee's, not this file's", follows: "apps/api/src/modules/payments/jobs/payout-batch-expiry.job.ts#PayoutBatchExpiryJob.run(tx)" },
    "'COMMIT'",
    "'ROLLBACK'",
  ],
  "apps/api/src/modules/payments/jobs/payout-batch-stall-release.job.ts": [
    "'BEGIN'",
    { src: "sql", handoff: "TxContext adapter over the kv_relay client, handed to PayoutBatchRepository.findStalledForRelease (FOLLOW-18 D-1, behind payout_batch_stall_release; MONEY TERRITORY, read only): those statements are the callee's, not this file's", follows: "apps/api/src/modules/payments/jobs/payout-batch-stall-release.job.ts#PayoutBatchStallReleaseJob.run(tx)" },
    "'COMMIT'",
    "'ROLLBACK'",
  ],
  "apps/api/src/modules/payments/jobs/payout-reconciliation.job.ts": [
    "'BEGIN'",
    { src: "sql", handoff: "TxContext adapter over the kv_relay client, handed to PayoutRepository.findStaleProcessing (FOLLOW-19 R-2, behind payout_reconciliation; MONEY TERRITORY, read only): those statements are the callee's, not this file's", follows: "apps/api/src/modules/payments/jobs/payout-reconciliation.job.ts#PayoutReconciliationJob.run(tx)" },
    "'COMMIT'",
    "'ROLLBACK'",
  ],
  "apps/api/src/modules/payments/jobs/payout-execution.job.ts": [
    "'BEGIN'",
    { src: "sql", handoff: "TxContext adapter over the kv_relay client, handed to PayoutRepository.claimQueued (MONEY): those statements are the callee's, not this file's", follows: "apps/api/src/modules/payments/jobs/payout-execution.job.ts#PayoutExecutionJob.run(tx)" },
    "'COMMIT'",
    "'ROLLBACK'",
  ],
  "apps/api/src/modules/payments/jobs/settlement-statements.job.ts": [
    "'BEGIN'",
    { src: "sql", handoff: "TxContext adapter over the kv_relay client, handed to SettlementLineRepository.findSellersWithOpenLines (MONEY): those statements are the callee's, not this file's", follows: "apps/api/src/modules/payments/jobs/settlement-statements.job.ts#SettlementStatementsJob.run(tx)" },
    "'COMMIT'",
    "'ROLLBACK'",
  ],
  "apps/api/src/modules/payments/services/payout-batch.service.ts": [
    "'BEGIN'",
    { src: "sql", handoff: "TxContext adapter over the kv_relay client, handed to the batch claim / execute callbacks of runDue (MONEY): those statements are the callee's, not this file's", follows: "apps/api/src/modules/payments/services/payout-batch.service.ts#PayoutBatchService.withTx(tx)" },
    "'COMMIT'",
    "'ROLLBACK'",
  ],
  "apps/api/src/modules/promotions/jobs/festival-campaign-scheduler.job.ts": [
    "'BEGIN'",
    { src: "sql", handoff: "TxContext adapter over the kv_relay client, handed to the promotions repository's findFestivalToggles: those statements are the callee's, not this file's", follows: "apps/api/src/modules/promotions/jobs/festival-campaign-scheduler.job.ts#FestivalCampaignSchedulerJob.run(tx)" },
    "'COMMIT'",
    "'ROLLBACK'",
  ],
  "apps/api/src/modules/promotions/jobs/promo-budget-watch.job.ts": [
    "'BEGIN'",
    { src: "sql", handoff: "TxContext adapter over the kv_relay client, handed to the promotions repository's findBudgetExhausted: those statements are the callee's, not this file's", follows: "apps/api/src/modules/promotions/jobs/promo-budget-watch.job.ts#PromoBudgetWatchJob.run(tx)" },
    "'COMMIT'",
    "'ROLLBACK'",
  ],
  "apps/api/src/modules/requirements/repositories/requirement.repository.ts": [
    "`SELECT id FROM tenants WHERE deleted_at IS NULL ORDER BY id`",
  ],
  "apps/api/src/modules/reviews/jobs/review-prompts.job.ts": [
    "'BEGIN'",
    { src: "sql", handoff: "TxContext adapter over the kv_relay client, handed to ReviewRepository.dueTenants and findDueForPrompt: those statements are the callee's, not this file's", follows: "apps/api/src/modules/reviews/jobs/review-prompts.job.ts#ReviewPromptsJob.run(tx)" },
    "`INSERT INTO outbox_events (tenant_id, aggregate_type, aggregate_id, event_type, payload) VALUES ($1,'order',$2,$3,$4::jsonb)`",
    "`INSERT INTO outbox_events (tenant_id, aggregate_type, aggregate_id, event_type, payload) VALUES ($1,'order',$2,$3,$4::jsonb)`",
    "'COMMIT'",
    "'ROLLBACK'",
  ],
  "apps/api/src/modules/schemes/jobs/eligibility-sweep.job.ts": [
    "`SELECT id FROM tenants WHERE deleted_at IS NULL ${only ? 'AND id = ANY($1::uuid[])' : ''} ORDER BY id`",
  ],
  "apps/api/src/modules/support/jobs/platform-reply-delivery.cadence-job.ts": [
    "`SELECT id FROM support_platform_replies WHERE status = 'queued' AND deleted_at IS NULL AND attempts < $2 ORDER BY queued_at LIMIT $1`",
    "'BEGIN'",
    "`SELECT r.id, r.tenant_id, r.ticket_id, r.body, r.language_code, r.idempotency_key, r.attempts, t.ticket_no, t.requester_user_id, t.status AS ticket_status FROM support_platform_replies r JOIN support_tickets t ON t.id = r.ticket_id WHERE r.id = $1 AND r.status = 'queued' AND r.deleted_at IS NULL FOR UPDATE OF r SKIP LOCKED`",
    "'ROLLBACK'",
    "`UPDATE support_platform_replies SET attempts = attempts + 1, updated_at = now() WHERE id = $1`",
    "'COMMIT'",
    "`SELECT set_config('app.tenant_id', $1, true)`",
    { src: "sql", handoff: "TxContext adapter over the kv_relay client, handed to NotificationService.fanout (the same spine the N-1 spec drives as kv_relay): those statements are the callee's, not this file's", follows: "apps/api/src/modules/support/jobs/platform-reply-delivery.cadence-job.ts#PlatformReplyDeliveryCadenceJob.run(tx)" },
    "'COMMIT'",
    "'ROLLBACK'",
    "`UPDATE support_platform_replies SET attempts = attempts + 1, status = CASE WHEN attempts + 1 >= $3 THEN 'failed'::support_platform_reply_status ELSE status END, settled_at = CASE WHEN attempts + 1 >= $3 THEN now() ELSE settled_at END, detail = $2, updated_at = now() WHERE id = $1 AND status = 'queued' AND deleted_at IS NULL`",
    "`UPDATE support_platform_replies SET status = $2::support_platform_reply_status, settled_at = now(), detail = $3, recipient_user_id = COALESCE($4, recipient_user_id), notification_event_code = CASE WHEN $2 = 'delivered' THEN $5 ELSE notification_event_code END, updated_at = now() WHERE id = $1`",
  ],
  "apps/api/src/modules/support/jobs/sla-breach-escalation.job.ts": [
    "`SELECT tenant_id, id FROM support_tickets WHERE status NOT IN ('resolved','closed','escalated') AND deleted_at IS NULL AND sla_resolution_due IS NOT NULL AND sla_resolution_due < now() ORDER BY sla_resolution_due LIMIT $1`",
  ],
  "apps/api/src/modules/tenancy/jobs/renewal-invoices.job.ts": [
    "'BEGIN'",
    { src: "sql", handoff: "TxContext adapter over the kv_relay client, handed to SubscriptionRepository.findDueToRenew (MONEY): those statements are the callee's, not this file's", follows: "apps/api/src/modules/tenancy/jobs/renewal-invoices.job.ts#RenewalInvoicesJob.run(tx)" },
    "'COMMIT'",
    "'ROLLBACK'",
  ],
  "apps/api/src/modules/tenancy/jobs/saas-billing-cycle.job.ts": [
    "'BEGIN'",
    { src: "sql", handoff: "TxContext adapter over the kv_relay client, handed to SubscriptionRepository.findPeriodEndedWithDebt and SaasInvoiceRepository.findOwingPastDue (MONEY): those statements are the callee's, not this file's", follows: "apps/api/src/modules/tenancy/jobs/saas-billing-cycle.job.ts#SaasBillingCycleJob.run(tx)" },
    "'COMMIT'",
    "'ROLLBACK'",
    "'BEGIN'",
    { src: "sql", handoff: "TxContext adapter over the kv_relay client, handed to SubscriptionRepository.findPeriodEndedWithDebt and SaasInvoiceRepository.findOwingPastDue (MONEY): those statements are the callee's, not this file's", follows: "apps/api/src/modules/tenancy/jobs/saas-billing-cycle.job.ts#SaasBillingCycleJob.overdueFor(tx)" },
    "'COMMIT'",
    "'ROLLBACK'",
    "`SELECT COALESCE(SUM(total_minor - paid_minor), 0)::text AS owing FROM saas_invoices WHERE subscription_id = $1 AND deleted_at IS NULL AND status IN ('issued','partially_paid','overdue') AND total_minor > paid_minor`",
  ],
  "apps/api/src/modules/tenancy/jobs/trial-expiry.job.ts": [
    "'BEGIN'",
    { src: "sql", handoff: "TxContext adapter over the kv_relay client, handed to SubscriptionRepository.findTrialsEnding: those statements are the callee's, not this file's", follows: "apps/api/src/modules/tenancy/jobs/trial-expiry.job.ts#TrialExpiryJob.run(tx)" },
    "`INSERT INTO outbox_events (tenant_id, aggregate_type, aggregate_id, event_type, payload) VALUES ($1,'subscription',$2,$3,$4::jsonb)`",
    "'COMMIT'",
    "'ROLLBACK'",
  ],
  "apps/api/src/modules/tenancy/jobs/usage-limit-alerts.job.ts": [
    "'BEGIN'",
    "`SELECT 1 FROM ops_job_runs WHERE job_code=$1 AND status='completed' AND detail->>'runDate'=$2 LIMIT 1`",
    "'ROLLBACK'",
    "`SELECT s.tenant_id, pl.limit_code, pl.limit_value, uc.used_value FROM subscriptions s JOIN plan_limits pl ON pl.plan_id = s.plan_id JOIN usage_counters uc ON uc.tenant_id = s.tenant_id AND uc.metric_code = pl.limit_code AND uc.period = date_trunc('month', $1::timestamptz)::date WHERE s.status = 'active' AND pl.limit_value > 0 AND uc.used_value::numeric >= ($2::numeric * pl.limit_value) ORDER BY s.tenant_id LIMIT $3`",
    { src: "sql", handoff: "TxContext adapter over the kv_relay client, handed to the tenant-notice enrichment (TenantNoticeService.enrich): those statements are the callee's, not this file's", follows: "apps/api/src/modules/tenancy/jobs/usage-limit-alerts.job.ts#UsageLimitAlertsJob.run(tx)" },
    "`INSERT INTO outbox_events (tenant_id, aggregate_type, aggregate_id, event_type, payload) VALUES ($1,'tenant',$1,$2,$3::jsonb)`",
    "`INSERT INTO ops_job_runs (job_code, status, detail, finished_at) VALUES ($1,'completed',$2::jsonb, now())`",
    "'COMMIT'",
    "'ROLLBACK'",
  ],
  "apps/api/src/modules/tenancy/repositories/setting-governance.repository.ts": [
    "`SELECT id FROM tenants WHERE deleted_at IS NULL ORDER BY id`",
  ],
  "apps/api/src/modules/tenancy/repositories/tenant-branding.repository.ts": [
    "`SELECT tenant_id AS id FROM tenant_branding_proposals WHERE status='proposed' AND expires_at <= now() UNION SELECT tenant_id FROM tenant_domain_proposals WHERE status='proposed' AND expires_at <= now() ORDER BY 1`",
  ],
  "apps/api/src/modules/tenancy/repositories/tenant-domain.repository.ts": [
    "`SELECT DISTINCT tenant_id AS id FROM tenant_domains WHERE deleted_at IS NULL AND (verification_status IN ('pending', 'failed') OR kind = 'included') ORDER BY 1`",
  ],
  "apps/api/src/modules/tenant-api-keys/jobs/api-key-proposals-expiry.job.ts": [
    "`SELECT id FROM tenants WHERE deleted_at IS NULL ORDER BY id`",
  ],
  "apps/api/src/modules/tenant-integrations/jobs/integration-proposals-clock.job.ts": [
    "`SELECT id FROM tenants WHERE deleted_at IS NULL ORDER BY id`",
  ],
  "apps/api/src/modules/tenant-integrations/jobs/integration-reverify.job.ts": [
    "`SELECT DISTINCT tenant_id AS id FROM tenant_integrations WHERE is_active = true AND deleted_at IS NULL ORDER BY 1`",
  ],
  "apps/api/src/modules/traceability/repositories/trace-lot.repository.ts": [
    "`SELECT DISTINCT l.tenant_id FROM trace_lots l CROSS JOIN LATERAL (SELECT e.event_hash FROM trace_events e WHERE e.trace_lot_id = l.id AND e.tenant_id = l.tenant_id ORDER BY e.created_at DESC, e.id DESC LIMIT 1) h WHERE l.deleted_at IS NULL AND (l.anchored_at IS NULL OR l.blockchain_anchor IS DISTINCT FROM h.event_hash) LIMIT $1`",
  ],
  "apps/worker/src/db.ts": [
    { src: "`SET statement_timeout = ${Math.trunc(statementTimeoutMs)}`", notExplainable: "a session setting (SET statement_timeout): no table, no privilege — EXPLAIN cannot express it" },
  ],
  "apps/worker/src/jobs/dpdp-erasure-cooling.job.ts": [
    "`UPDATE data_subject_requests d SET status='in_progress', updated_at=now() WHERE request_type='erasure' AND status='open' AND cooling_ends_at IS NOT NULL AND cooling_ends_at <= now() RETURNING id, user_id, ${SUBJECT_TENANT} AS tenant_id`",
    "`SELECT d.id, d.user_id, ${SUBJECT_TENANT} AS tenant_id FROM data_subject_requests d WHERE d.request_type = 'erasure' AND d.status IN ('in_progress', 'blocked') AND d.deleted_at IS NULL AND d.cooling_ends_at IS NOT NULL AND d.cooling_ends_at <= now() AND coalesce(d.last_attempt_at, d.updated_at) <= now() - interval '55 minutes' AND NOT EXISTS (SELECT 1 FROM outbox_events e WHERE e.status = 'pending' AND e.event_type = 'identity.erasure_ready' AND e.aggregate_id = d.user_id) ORDER BY d.last_attempt_at NULLS FIRST, d.id LIMIT ${ERASURE_REDRIVE_LIMIT}`",
    "`INSERT INTO outbox_events (tenant_id, aggregate_type, aggregate_id, event_type, payload, status, created_at) VALUES ($1, 'user', $2, 'identity.erasure_ready', $3::jsonb, 'pending', now())`",
  ],
  "apps/worker/src/jobs/ensure-partitions.job.ts": [
    { src: "'CALL ensure_partitions()'", notExplainable: "CALL (a procedure that runs DDL: it creates the next partitions) — EXPLAIN cannot express it; the gate checks kv_relay's EXECUTE on the procedure instead", executes: "ensure_partitions" },
    "`SELECT MIN(EXTRACT(EPOCH FROM (to_timestamp(split_part(c.relname,'_p',2),'YYYYMM') + interval '1 month' - now()))/86400)::int AS days FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid WHERE c.relname ~ '_p[0-9]{6}$'`",
  ],
  "apps/worker/src/jobs/idempotency-purge.job.ts": [
    "`DELETE FROM idempotency_keys WHERE ctid IN ( SELECT ctid FROM idempotency_keys WHERE expires_at < now() LIMIT 10000)`",
  ],
  "apps/worker/src/jobs/media-storage-purge.job.ts": [
    "`SELECT (is_enabled AND rollout_pct >= 100 AND rules = '{}'::jsonb) AS on FROM feature_flags WHERE key = $1 AND deleted_at IS NULL`",
    "`SELECT count(*)::text AS pending, count(*) FILTER (WHERE storage_purge_attempts >= $1)::text AS stuck FROM media_assets WHERE storage_purge_requested_at IS NOT NULL AND storage_purged_at IS NULL`",
    "`SELECT id, s3_key, thumb_s3_key, storage_purge_reason, storage_purge_attempts FROM media_assets WHERE storage_purge_requested_at IS NOT NULL AND deleted_at IS NOT NULL AND storage_purged_at IS NULL AND (storage_purge_next_at IS NULL OR storage_purge_next_at <= now()) ORDER BY storage_purge_next_at NULLS FIRST, storage_purge_requested_at, id LIMIT ${MEDIA_PURGE_BATCH}`",
    "`UPDATE media_assets SET storage_purge_attempts = $2, storage_purge_last_error = $3, storage_purge_next_at = now() + make_interval(secs => $4) WHERE id = $1 AND storage_purge_requested_at IS NOT NULL AND deleted_at IS NOT NULL AND storage_purged_at IS NULL`",
    "`SELECT object_role FROM media_storage_purge_evidence WHERE media_asset_id = $1`",
    "`INSERT INTO media_storage_purge_evidence (media_asset_id, object_role, key_sha256, purge_reason, outcome, versions_deleted, deleted_at) VALUES ($1, $2, $3, $4, $5, $6, now()) ON CONFLICT (media_asset_id, object_role) DO NOTHING`",
    "`UPDATE media_assets SET storage_purged_at = now(), storage_purge_last_error = NULL, storage_purge_next_at = NULL WHERE id = $1 AND storage_purge_requested_at IS NOT NULL AND deleted_at IS NOT NULL AND storage_purged_at IS NULL`",
  ],
  "apps/worker/src/jobs/outbox-gauge.job.ts": [
    "`SELECT count(*)::int AS n FROM outbox_events WHERE status='pending'`",
  ],
  "apps/worker/src/jobs/payout-gateway-recon.job.ts": [
    "`SELECT count(*)::text AS n FROM reconciliation_runs WHERE run_type = 'daily_gateway' AND created_at >= date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'`",
    "`SELECT id, tenant_id, CASE WHEN reference_type = ANY($1::text[]) THEN 'unreserved_batch_payout' ELSE 'reservation_missing' END AS reason FROM payouts WHERE status NOT IN ('cancelled','failed','reversed') AND ledger_txn_id IS NULL UNION ALL SELECT id, tenant_id, 'settled_without_gateway' FROM payouts WHERE status IN ('success','processing') AND gateway_payout_id IS NULL UNION ALL SELECT id, tenant_id, 'stuck_processing' FROM payouts WHERE status = 'processing' AND updated_at < now() - make_interval(hours => $2)`",
    "`SELECT count(*)::text AS n FROM payouts`",
    "`INSERT INTO reconciliation_runs (run_type, period_start, period_end, status, checked_count, mismatches, finished_at) VALUES ('daily_gateway', now() - interval '1 day', now(), $1, $2, $3::jsonb, now())`",
    "`SELECT mismatches, EXTRACT(EPOCH FROM (now() - COALESCE(finished_at, created_at)))::text AS age FROM reconciliation_runs WHERE run_type = 'daily_gateway' ORDER BY created_at DESC LIMIT 1`",
  ],
  "apps/worker/src/jobs/payout-queue-monitor.job.ts": [
    { src: "`WITH gates AS (${QUEUED_PAYOUT_GATES_SQL}) SELECT (SELECT count(*) FROM gates WHERE claimable AND ready_at < now() - make_interval(mins => $1))::text AS queued_stuck, (SELECT count(*) FROM payouts WHERE status = 'processing' AND updated_at < now() - make_interval(mins => $2))::text AS processing_stuck, (SELECT ${mins('min(ready_at)')} FROM gates WHERE claimable) AS oldest_claimable_mins, (SELECT count(*) FROM gates WHERE held_destination_not_verified)::text AS held_destination_not_verified, (SELECT count(*) FROM gates WHERE held_batch_not_due)::text AS held_batch_not_due, (SELECT count(*) FROM gates WHERE held_retry_backoff)::text AS held_retry_backoff, (SELECT ${mins('min(created_at)')} FROM gates WHERE held_destination_not_verified) AS oldest_held_destination_not_verified, (SELECT ${mins('min(created_at)')} FROM gates WHERE held_batch_not_due) AS oldest_held_batch_not_due, (SELECT ${mins('min(created_at)')} FROM gates WHERE held_retry_backoff) AS oldest_held_retry_backoff`", sql: ["WITH gates AS (\n  SELECT g.id, g.created_at, g.ready_at,\n         (g.batch_ok AND g.destination_ok AND g.retry_ok AND g.purpose_ok) AS claimable,\n         NOT g.destination_ok AS held_destination_not_verified,\n         g.batch_not_due      AS held_batch_not_due,\n         NOT g.retry_ok       AS held_retry_backoff\n    FROM (\n      SELECT p.id, p.created_at,\n             GREATEST(p.created_at, COALESCE(b.approved_at, p.created_at), b.decided_at, b.execute_at, p.next_retry_at) AS ready_at,\n             -- claimQueued: unbatched, or inside an approved/executing batch whose execute_at is due\n             COALESCE(p.batch_id IS NULL\n                      OR (b.status IN ('approved','executing') AND (b.execute_at IS NULL OR b.execute_at <= now())), false) AS batch_ok,\n             -- claimQueued: the destination passes the ₹1 gate (0257's definer lookup)\n             COALESCE(kv_payout_destination_verified(p.bank_account_id), false) AS destination_ok,\n             -- claimQueued: a requeued payout waits out its backoff\n             (p.next_retry_at IS NULL OR p.next_retry_at <= now()) AS retry_ok,\n             -- claimQueued: a rides_batch purpose is never claimed unbatched\n             (p.batch_id IS NOT NULL\n              OR NOT EXISTS (SELECT 1 FROM lookup_values lv\n                              WHERE lv.id = p.purpose_id AND COALESCE((lv.meta->>'rides_batch')::boolean, false))) AS purpose_ok,\n             -- held only by the clock: the batch is approved but its execute_at has not come\n             COALESCE(p.batch_id IS NOT NULL AND b.status IN ('approved','executing') AND b.execute_at > now(), false) AS batch_not_due\n        FROM payouts p\n        LEFT JOIN payout_batches b ON b.id = p.batch_id\n       WHERE p.status = 'queued'\n    ) g)\n       SELECT\n         (SELECT count(*) FROM gates WHERE claimable AND ready_at < now() - make_interval(mins => $1))::text AS queued_stuck,\n         (SELECT count(*) FROM payouts\n           WHERE status = 'processing' AND updated_at < now() - make_interval(mins => $2))::text AS processing_stuck,\n         (SELECT COALESCE(floor(EXTRACT(EPOCH FROM (now() - min(ready_at))) / 60), 0)::text FROM gates WHERE claimable) AS oldest_claimable_mins,\n         (SELECT count(*) FROM gates WHERE held_destination_not_verified)::text AS held_destination_not_verified,\n         (SELECT count(*) FROM gates WHERE held_batch_not_due)::text            AS held_batch_not_due,\n         (SELECT count(*) FROM gates WHERE held_retry_backoff)::text            AS held_retry_backoff,\n         (SELECT COALESCE(floor(EXTRACT(EPOCH FROM (now() - min(created_at))) / 60), 0)::text FROM gates WHERE held_destination_not_verified) AS oldest_held_destination_not_verified,\n         (SELECT COALESCE(floor(EXTRACT(EPOCH FROM (now() - min(created_at))) / 60), 0)::text FROM gates WHERE held_batch_not_due)            AS oldest_held_batch_not_due,\n         (SELECT COALESCE(floor(EXTRACT(EPOCH FROM (now() - min(created_at))) / 60), 0)::text FROM gates WHERE held_retry_backoff)            AS oldest_held_retry_backoff"], note: "QUEUED_PAYOUT_GATES_SQL and mins() from the same file, expanded" },
  ],
  "apps/worker/src/jobs/pending-plan-change.job.ts": [
    "`SELECT (is_enabled AND rollout_pct >= 100 AND rules = '{}'::jsonb) AS on FROM feature_flags WHERE key = $1 AND deleted_at IS NULL`",
    "`SELECT id, tenant_id, plan_id, pending_plan_id, pending_price_minor::text AS price, pending_effective_date::text AS eff FROM subscriptions WHERE pending_plan_id IS NOT NULL AND pending_effective_date <= $1::date AND deleted_at IS NULL ORDER BY pending_effective_date LIMIT $2`",
    "'BEGIN'",
    "`UPDATE subscriptions SET plan_id = pending_plan_id, price_minor = pending_price_minor, pending_plan_id = NULL, pending_price_minor = NULL, pending_effective_date = NULL, pending_reason = NULL, updated_at = now() WHERE id = $1 AND pending_plan_id IS NOT NULL AND pending_effective_date <= $2::date`",
    "'ROLLBACK'",
    "`UPDATE subscription_plan_changes SET applied_at = now() WHERE tenant_id = $1 AND subscription_id = $2 AND applied_at IS NULL AND direction = 'downgrade'`",
    "`INSERT INTO audit_log (tenant_id, actor_user_id, actor_role, action, entity_type, entity_id, old_value, new_value, reason) VALUES ($1, NULL, 'system', 'subscription.plan_change_applied', 'subscription', $2, $3::jsonb, $4::jsonb, $5)`",
    "`SELECT DISTINCT utr.user_id::text AS user_id FROM user_tenant_roles utr JOIN roles ro ON ro.id = utr.role_id WHERE utr.tenant_id = $1 AND ro.code = 'tenant_admin' AND utr.is_active AND utr.deleted_at IS NULL AND NOT EXISTS (SELECT 1 FROM tenant_member_suspensions s WHERE s.tenant_id = utr.tenant_id AND s.user_id = utr.user_id AND s.lifted_at IS NULL AND s.deleted_at IS NULL) ORDER BY 1`",
    "`SELECT id::text AS id, default_name FROM plans WHERE id = ANY($1::uuid[])`",
    "`INSERT INTO outbox_events (tenant_id, aggregate_type, aggregate_id, event_type, payload) VALUES ($1,'subscription',$2,'tenancy.plan_change_applied',$3::jsonb)`",
    "'COMMIT'",
    "'ROLLBACK'",
  ],
  "apps/worker/src/jobs/recon-internal-balance.job.ts": [
    "`SELECT mismatches FROM reconciliation_runs WHERE run_type = 'internal_balance' ORDER BY created_at DESC LIMIT 1`",
    "`SELECT a.id, a.cached_balance_minor::text AS cached, s.actual::text AS actual FROM ( SELECT id, cached_balance_minor FROM wallet_accounts WHERE ($1::uuid IS NULL OR id > $1) ORDER BY id LIMIT $2 ) a CROSS JOIN LATERAL ( SELECT COALESCE(SUM(e.amount_minor), 0) AS actual FROM ledger_entries e WHERE e.account_id = a.id ) s WHERE a.cached_balance_minor <> s.actual`",
    "`WITH page AS (SELECT id FROM wallet_accounts WHERE ($1::uuid IS NULL OR id > $1) ORDER BY id LIMIT $2) SELECT (SELECT id::text FROM page ORDER BY id DESC LIMIT 1) AS last, (SELECT count(*) FROM page)::text AS n`",
    "`INSERT INTO reconciliation_runs (run_type, period_start, period_end, status, checked_count, mismatches, finished_at) VALUES ('internal_balance', now(), now(), $1, $2, $3::jsonb, now())`",
  ],
  "apps/worker/src/jobs/recon-zero-sum.job.ts": [
    "`SELECT txn_id FROM ledger_entries WHERE created_at >= now() - interval '24 hours' GROUP BY txn_id HAVING SUM(amount_minor) <> 0 LIMIT 1000`",
    "`SELECT count(DISTINCT txn_id)::text AS n FROM ledger_entries WHERE created_at >= now() - interval '24 hours'`",
    "`INSERT INTO reconciliation_runs (run_type, period_start, period_end, status, checked_count, mismatches, finished_at) VALUES ('zero_sum_monitor', now() - ($1 || ' hours')::interval, now(), $2, $3, $4::jsonb, now())`",
    "`SELECT EXTRACT(EPOCH FROM (now() - max(COALESCE(finished_at, created_at))))::text AS age FROM reconciliation_runs`",
  ],
  "apps/worker/src/jobs/retention-enforcer.job.ts": [
    "`SELECT table_name, active_months, active_days, action FROM data_retention_policies WHERE is_active = true AND action = 'delete' AND deleted_at IS NULL`",
    "`SELECT EXISTS ( SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name=$1 AND column_name='created_at') AS ok`",
    { src: "`DELETE FROM \"${p.table_name}\" WHERE (tableoid, ctid) IN ( SELECT tableoid, ctid FROM \"${p.table_name}\" WHERE created_at < now() - $1::interval LIMIT 5000)`", sql: ["DELETE FROM \"webhook_deliveries\" WHERE (tableoid, ctid) IN ( SELECT tableoid, ctid FROM \"webhook_deliveries\" WHERE created_at < now() - $1::interval LIMIT 5000)"], note: "one DELETE per active delete policy with a window (webhook_deliveries 90 days; the three erasure-scoped ones, window 0, are skipped by the job). PC-56 FOLLOW-11 R-2: notifications (6 months) is SKIPPED by name — its retention is the whole-partition drop in db/scripts/archive-partitions.js behind notification_retention — so N-3's refused DELETE is gone, not granted" },
  ],
  "apps/worker/src/jobs/scheduled-reports.job.ts": [
    "`SELECT id, report, cadence::text AS cadence, hour_ist, weekday_iso, recipients FROM scheduled_reports WHERE is_active AND deleted_at IS NULL AND next_run_at IS NOT NULL AND next_run_at <= now() ORDER BY next_run_at LIMIT $1 FOR UPDATE SKIP LOCKED`",
    "`UPDATE scheduled_reports SET next_run_at = $2, last_run_at = now(), updated_at = now() WHERE id = $1`",
    "`SELECT COALESCE(SUM(total_minor), 0)::text AS issued_minor, COALESCE(SUM(paid_minor), 0)::text AS paid_minor, count(*)::int AS invoices, count(*) FILTER (WHERE status = 'overdue')::int AS overdue FROM saas_invoices WHERE deleted_at IS NULL AND status <> 'void' AND created_at >= $1::date AND created_at < ($2::date + interval '1 day')`",
    "`INSERT INTO scheduled_report_runs (schedule_id, status, summary, row_count, recipients, detail, period_start, period_end) VALUES ($1, 'provider_pending', $2::jsonb, $3, $4, $5, $6::date, $7::date) ON CONFLICT DO NOTHING`",
    "`INSERT INTO scheduled_report_runs (schedule_id, status, summary, row_count, recipients, detail, period_start, period_end) VALUES ($1, 'failed', '{}'::jsonb, 0, $2, $3, $4::date, $5::date) ON CONFLICT DO NOTHING`",
  ],
  "apps/worker/src/jobs/support-escalations.job.ts": [
    "`SELECT id FROM support_policies WHERE is_active AND deleted_at IS NULL LIMIT 1`",
    "`SELECT severity, after_minutes, channel::text AS channel, target_role FROM support_policy_escalations WHERE policy_id = $1 AND deleted_at IS NULL ORDER BY severity, after_minutes`",
    "`SELECT t.id, t.severity, t.sla_first_response_due, t.sla_resolution_due, CASE WHEN t.first_responded_at IS NULL AND t.sla_first_response_due IS NOT NULL AND t.sla_first_response_due < now() THEN GREATEST(0, EXTRACT(EPOCH FROM (now() - t.sla_first_response_due))::int / 60) END AS fr_late_min, CASE WHEN t.resolved_at IS NULL AND t.sla_resolution_due IS NOT NULL AND t.sla_resolution_due < now() THEN GREATEST(0, EXTRACT(EPOCH FROM (now() - t.sla_resolution_due))::int / 60) END AS res_late_min FROM support_tickets t WHERE t.deleted_at IS NULL AND t.status IN ('open','pending_customer','pending_internal','escalated','reopened') AND ( (t.first_responded_at IS NULL AND t.sla_first_response_due IS NOT NULL AND t.sla_first_response_due < now()) OR (t.resolved_at IS NULL AND t.sla_resolution_due IS NOT NULL AND t.sla_resolution_due < now()) ) ORDER BY t.severity, t.sla_first_response_due NULLS LAST LIMIT $1`",
    "`INSERT INTO support_escalation_events (ticket_id, policy_id, severity, after_minutes, channel, target_role, breach_kind, breached_at, status, detail) VALUES ($1,$2,$3,$4,$5::support_escalation_channel,$6,$7,$8,$9::support_escalation_status,$10) ON CONFLICT DO NOTHING`",
  ],
  "apps/worker/src/jobs/webhook-delivery.job.ts": [
    "`UPDATE webhook_endpoints SET secret_enc_prev = NULL, prev_expires_at = NULL, updated_at = now() WHERE prev_expires_at <= now() AND deleted_at IS NULL`",
    "`SELECT d.id, d.created_at::text AS created_raw, d.tenant_id, d.endpoint_id, d.endpoint_kind, d.event_type, d.payload::text AS body, d.attempt, d.retry_step, d.payload_version, t.url, t.secret_enc, CASE WHEN t.prev_expires_at > now() THEN t.secret_enc_prev END AS secret_prev FROM webhook_deliveries d JOIN webhook_delivery_targets t ON t.id = d.endpoint_id AND t.kind = d.endpoint_kind WHERE d.state IN ('pending', 'retrying') AND d.next_retry_at IS NOT NULL AND d.next_retry_at <= now() AND t.status = 'active' AND t.deleted_at IS NULL ORDER BY d.next_retry_at, d.created_at, d.id LIMIT $1`",
    "'BEGIN'",
    "`INSERT INTO webhook_delivery_attempts (tenant_id, delivery_id, delivery_created_at, endpoint_id, endpoint_kind, attempt_no, outcome, status_code, duration_ms, error, signed_at, signatures) VALUES ($1, $2, $3::timestamptz, $4, $5, $6, $7, $8, $9, $10, $11, $12)`",
    "`UPDATE webhook_deliveries SET attempt = $3::smallint, state = $4::text, retry_step = $5::smallint, status_code = COALESCE($6::int, status_code), succeeded = ($4::text = 'delivered'), next_retry_at = CASE WHEN $4::text = 'retrying' THEN now() + make_interval(secs => $7::double precision) END, last_error = $8::text, last_attempt_at = now(), delivered_at = CASE WHEN $4::text = 'delivered' THEN now() ELSE delivered_at END WHERE id = $1::uuid AND created_at = $2::timestamptz AND state IN ('pending', 'retrying') AND attempt = $9::smallint`",
    "'COMMIT'",
    "'ROLLBACK'",
    "`UPDATE webhook_endpoints SET status = $3::text, paused_reason = $4::text, paused_at = now(), updated_at = now() WHERE id = $1::uuid AND tenant_id = $2::uuid AND status = 'active' AND deleted_at IS NULL RETURNING url, developer_email, created_by`",
    "`UPDATE webhook_deliveries SET state = 'held', next_retry_at = NULL WHERE tenant_id = $1 AND endpoint_id = $2 AND endpoint_kind = 'tenant' AND state IN ('pending', 'retrying')`",
    "`SELECT u.id, true AS dev FROM users u JOIN user_tenant_roles utr ON utr.user_id = u.id AND utr.tenant_id = $1 AND utr.is_active WHERE $2::text IS NOT NULL AND lower(u.email) = lower($2::text) AND u.deleted_at IS NULL UNION SELECT $3::uuid, false WHERE $3::uuid IS NOT NULL`",
    "`INSERT INTO outbox_events (tenant_id, aggregate_type, aggregate_id, event_type, payload) VALUES ($1, 'webhook_endpoint', $2, 'webhooks.endpoint_paused', $3::jsonb)`",
    "`INSERT INTO audit_log (tenant_id, actor_user_id, actor_role, action, entity_type, entity_id, old_value, new_value, reason) VALUES ($1, NULL, 'system', $2, 'webhook_endpoint', $3, $4::jsonb, $5::jsonb, $6)`",
  ],
};
