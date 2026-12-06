// apps/api/test/kv-relay/callees.js · PC-56 FOLLOW-7 H-1 — WHAT THE 24 HAND-OFFS RUN ON THE kv_relay CLIENT, IN THEIR CALLEES.
//
// FOLLOW-6's registry (./statements.js) marks 24 TxContext hand-offs: a kv_relay job wraps its client as a `{ query }` executor and
// passes it to a repository, a service or a callback. Every statement that callee runs on the executor runs AS kv_relay, and a
// refused one fails the job just as silently as a statement in the job file. Each hand-off entry in ./statements.js names, in
// `follows`, the node below where its executor starts; the N-5 gate (follow6-kv-relay-grants.integration.spec.ts) EXPLAINs, as
// kv_relay, every statement of every node reachable from it.
//
// KEPT HONEST STATICALLY: follow6-kv-relay-registry.spec.ts runs ./follow.js (which walks from each hand-off into its callees through
// the source: fields, imports, interfaces, callbacks) and requires this file to be EXACTLY that graph: the same nodes, each with the
// same statements in source order and the same calls in first-call order. A callee that gains a statement, or a new callee, fails it.
//
// NODE SHAPE: '<file>#<Class.method>(<executor parameter>)': {
//   statements: [ entries shaped as in ./statements.js: '<src>' or { src, sql: [...], note } when the SQL is built at run time ],
//   calls: [ '<node key>' (the executor passed on), or { call, why } (passed somewhere the source cannot name: the reason why) ],
// }
// PC-56 FOLLOW-10b: S-2 (findExpiringSoon) and S-3 (findDueToTimeout) are no longer STOPPED — 0267 grants kv_relay SELECT on exactly the
// columns each reads, and each claim dropped its FOR UPDATE (released at the claim's own COMMIT, it guarded nothing).
// PC-56 FOLLOW-11 R-1: S-4 is no longer STOPPED — the lapse clock claims through findDueForLapse, 0269 grants kv_relay SELECT on exactly its
// five columns (no lock, no UPDATE: each move is kv_app's), and the clock reads `membership_auto_lapse` (OFF) before anything else.
// PC-56 FOLLOW-17b E-1: the payout-batch expiry clock claims through findDueForExpiry (kv_relay reads payout_batches already: no grant, no
// lock, no write as kv_relay); each expiry is kv_app's, under RLS (PayoutBatchExpiryService), and the clock reads `payout_batch_expiry` first.
// PC-56 FOLLOW-18 D-1: the stall-release clock claims through findStalledForRelease (kv_relay reads payout_batches and payouts already: no
// grant, no lock, no write as kv_relay); each release is kv_app's, under RLS (PayoutBatchStallReleaseService); the clock reads
// `payout_batch_stall_release` first.
// PC-56 FOLLOW-19 R-2: the payout reconciliation clock reads its candidates through findStaleProcessing (kv_relay reads payouts already: no
// grant, no lock, no write as kv_relay); each payout is reconciled as kv_app, under RLS (PayoutReconciliationService); the clock reads
// `payout_reconciliation` first.
// MONEY CALLEES (payouts, payout batches, settlement lines, subscriptions, saas invoices) are only READ here, never edited: their
// statements are EXPLAINed (no row is touched: PREPARE/EXPLAIN inside a READ ONLY transaction that is rolled back).
'use strict';

module.exports = {
  "apps/api/src/core/media/image-processing.job.ts#ImageProcessingJob.run(tx)": {
    statements: [
    ],
    calls: [
      "apps/api/src/core/media/media.repository.ts#MediaRepository.claimUnstrippedImages(systemTx)",
    ],
  },
  "apps/api/src/core/media/media.repository.ts#MediaRepository.claimUnstrippedImages(systemTx)": {
    statements: [
      "`SELECT id, tenant_id, s3_key, mime_type FROM media_assets WHERE kind='image' AND scan_status='clean' AND exif_stripped=false ORDER BY created_at LIMIT $1 FOR UPDATE SKIP LOCKED`",
    ],
    calls: [],
  },
  "apps/api/src/core/outbox/outbox.dispatcher.ts#OutboxDispatcher.claimAndProcess(tx)": {
    statements: [
    ],
    calls: [
      { call: "h.handle", why: "every outbox handler registered for the event type (this.registry.handlersFor(eventType)), chosen at run time: a static walk cannot name them. They are proven as kv_relay by src/__tests__/relay-handlers-as-kv-relay.integration.spec.ts (HOTFIX-2), which dispatches each registered handler through this dispatcher on a kv_relay login." },
    ],
  },
  "apps/api/src/modules/ai-governance/jobs/moderation-notice-delivery.cadence-job.ts#ModerationNoticeDeliveryCadenceJob.run(tx)": {
    statements: [
    ],
    calls: [
      "apps/api/src/modules/communication/services/notification.service.ts#NotificationService.fanout(tx)",
    ],
  },
  "apps/api/src/modules/communication/services/notification.service.ts#NotificationService.fanout(tx)": {
    statements: [
    ],
    calls: [
      "apps/api/src/modules/communication/repositories/notification-event.repository.ts#NotificationEventRepository.getByCode(tx)",
      "apps/api/src/modules/communication/repositories/notification-template.repository.ts#NotificationTemplateRepository.allowedPayloadNames(tx)",
      "apps/api/src/modules/communication/repositories/notification.repository.ts#NotificationRepository.profilesFor(tx)",
      "apps/api/src/modules/communication/repositories/notification-preference.repository.ts#NotificationPreferenceRepository.mapForUsers(tx)",
      "apps/api/src/modules/communication/repositories/quiet-hours.repository.ts#QuietHoursRepository.mapForUsers(tx)",
      "apps/api/src/modules/communication/repositories/quiet-hours.repository.ts#QuietHoursRepository.tenantContext(x)",
      "apps/api/src/modules/communication/repositories/notification-template.repository.ts#NotificationTemplateRepository.tenantLanguageOrder(tx)",
      "apps/api/src/modules/communication/services/notification.service.ts#NotificationService.promotionalConsent(tx)",
      "apps/api/src/modules/communication/services/notification.service.ts#NotificationService.recordSuppressed(tx)",
      "apps/api/src/modules/communication/services/notification.service.ts#NotificationService.deliver(tx)",
    ],
  },
  "apps/api/src/modules/communication/repositories/notification-event.repository.ts#NotificationEventRepository.getByCode(tx)": {
    statements: [
      "sql",
    ],
    calls: [],
  },
  "apps/api/src/modules/communication/repositories/notification-template.repository.ts#NotificationTemplateRepository.allowedPayloadNames(tx)": {
    statements: [
      "`SELECT name FROM notification_event_variables WHERE event_code = $1 AND deleted_at IS NULL`",
      "`SELECT subject, body FROM notification_templates WHERE event_code = $1 UNION ALL SELECT subject, body FROM notification_template_versions WHERE event_code = $1`",
    ],
    calls: [],
  },
  "apps/api/src/modules/communication/repositories/notification.repository.ts#NotificationRepository.profilesFor(tx)": {
    statements: [
      "`SELECT id, language_code, (email IS NOT NULL AND btrim(email) <> '') AS has_email, (phone IS NOT NULL AND btrim(phone) <> '') AS has_phone, (email_verified_at IS NOT NULL) AS email_verified FROM users WHERE id = ANY($1::uuid[]) AND deleted_at IS NULL`",
    ],
    calls: [],
  },
  "apps/api/src/modules/communication/repositories/notification-preference.repository.ts#NotificationPreferenceRepository.mapForUsers(tx)": {
    statements: [
      "`SELECT user_id, channel, is_enabled FROM notification_preferences WHERE user_id = ANY($1::uuid[]) AND event_code = $2`",
    ],
    calls: [],
  },
  "apps/api/src/modules/communication/repositories/quiet-hours.repository.ts#QuietHoursRepository.mapForUsers(tx)": {
    statements: [
      "`SELECT user_id, starts::text AS starts, ends::text AS ends, timezone FROM user_quiet_hours WHERE user_id = ANY($1::uuid[])`",
    ],
    calls: [],
  },
  "apps/api/src/modules/communication/repositories/quiet-hours.repository.ts#QuietHoursRepository.tenantContext(x)": {
    statements: [
      "`SELECT co.timezone, COALESCE(ts.value, d.default_value) AS win FROM tenants t JOIN countries co ON co.code = t.country_code LEFT JOIN setting_definitions d ON d.key = 'notification.quiet_hours_default' LEFT JOIN tenant_settings ts ON ts.key = d.key AND ts.tenant_id = t.id AND ts.deleted_at IS NULL WHERE t.id = $1`",
    ],
    calls: [],
  },
  "apps/api/src/modules/communication/repositories/notification-template.repository.ts#NotificationTemplateRepository.tenantLanguageOrder(tx)": {
    statements: [
      "sql",
    ],
    calls: [],
  },
  "apps/api/src/modules/communication/services/notification.service.ts#NotificationService.promotionalConsent(tx)": {
    statements: [
    ],
    calls: [
      "apps/api/src/modules/identity/services/consent.service.ts#ConsentService.grantedFor(x)",
    ],
  },
  "apps/api/src/modules/identity/services/consent.service.ts#ConsentService.grantedFor(x)": {
    statements: [
    ],
    calls: [
      "apps/api/src/modules/identity/repositories/consent.repository.ts#ConsentRepository.grantedFor(x)",
    ],
  },
  "apps/api/src/modules/identity/repositories/consent.repository.ts#ConsentRepository.grantedFor(x)": {
    statements: [
      "`SELECT DISTINCT ON (user_id) user_id, granted FROM consents WHERE user_id = ANY($1::uuid[]) AND purpose_code = $2 ORDER BY user_id, created_at DESC, id DESC`",
    ],
    calls: [],
  },
  "apps/api/src/modules/communication/services/notification.service.ts#NotificationService.recordSuppressed(tx)": {
    statements: [
    ],
    calls: [
      "apps/api/src/modules/communication/repositories/notification.repository.ts#NotificationRepository.insert(tx)",
      "apps/api/src/modules/communication/services/notification.service.ts#NotificationService.flush(tx)",
    ],
  },
  "apps/api/src/modules/communication/repositories/notification.repository.ts#NotificationRepository.insert(tx)": {
    statements: [
      "`INSERT INTO notifications (id, tenant_id, user_id, event_code, channel, template_id, template_version_id, language_code, payload, status, provider_msg_ref, cost_minor, sent_at, failed_at, failure_reason, suppressed_reason, held_until, fanout_key, attempts, next_attempt_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)`",
    ],
    calls: [],
  },
  "apps/api/src/modules/communication/services/notification.service.ts#NotificationService.flush(tx)": {
    statements: [
    ],
    calls: [
      "apps/api/src/core/outbox/outbox.writer.pg.ts#PgOutboxWriter.write(tx)",
    ],
  },
  "apps/api/src/core/outbox/outbox.writer.pg.ts#PgOutboxWriter.write(tx)": {
    statements: [
      "`INSERT INTO outbox_events (tenant_id, aggregate_type, aggregate_id, event_type, payload) VALUES ($1, $2, $3, $4, $5::jsonb)`",
    ],
    calls: [],
  },
  "apps/api/src/modules/communication/services/notification.service.ts#NotificationService.deliver(tx)": {
    statements: [
    ],
    calls: [
      "apps/api/src/modules/communication/services/notification.service.ts#NotificationService.resolveTemplate(tx)",
      "apps/api/src/modules/communication/services/notification.service.ts#NotificationService.dispatchInto(tx)",
      "apps/api/src/modules/communication/repositories/notification.repository.ts#NotificationRepository.insert(tx)",
      "apps/api/src/modules/communication/services/notification.service.ts#NotificationService.flush(tx)",
    ],
  },
  "apps/api/src/modules/communication/services/notification.service.ts#NotificationService.resolveTemplate(tx)": {
    statements: [
    ],
    calls: [
      "apps/api/src/modules/communication/repositories/notification-template.repository.ts#NotificationTemplateRepository.resolve(tx)",
    ],
  },
  "apps/api/src/modules/communication/repositories/notification-template.repository.ts#NotificationTemplateRepository.resolve(tx)": {
    statements: [
      "sql",
    ],
    calls: [],
  },
  "apps/api/src/modules/communication/services/notification.service.ts#NotificationService.dispatchInto(tx)": {
    statements: [
    ],
    calls: [
      "apps/api/src/modules/communication/services/notification.service.ts#NotificationService.deliverPush(tx)",
    ],
  },
  "apps/api/src/modules/communication/services/notification.service.ts#NotificationService.deliverPush(tx)": {
    statements: [
    ],
    calls: [
      "apps/api/src/modules/communication/repositories/push-device.repository.ts#PushDeviceRepository.deactivate(tx)",
    ],
  },
  "apps/api/src/modules/communication/repositories/push-device.repository.ts#PushDeviceRepository.deactivate(tx)": {
    statements: [
      "`UPDATE push_devices SET is_active=false, updated_at=now() WHERE user_id=$1 AND token=$2 AND is_active=true`",
    ],
    calls: [],
  },
  "apps/api/src/modules/catalogue/jobs/batch-expiry-alerts.job.ts#BatchExpiryAlertsJob.run(tx)": {
    statements: [
    ],
    calls: [
      "apps/api/src/modules/catalogue/repositories/product-batch.repository.ts#ProductBatchRepository.findExpiringSoon(tx)",
    ],
  },
  "apps/api/src/modules/catalogue/repositories/product-batch.repository.ts#ProductBatchRepository.findExpiringSoon(tx)": {
    statements: [
      "`SELECT id, tenant_id, product_id, expiry_date FROM product_batches WHERE deleted_at IS NULL AND is_recalled = false AND qty_remaining > 0 AND expiry_date = ANY($1::date[]) ORDER BY expiry_date ASC, id ASC LIMIT $2`",
    ],
    calls: [],
  },
  "apps/api/src/modules/catalogue/jobs/certificate-expiry-alerts.job.ts#CertificateExpiryAlertsJob.run(tx)": {
    statements: [
    ],
    calls: [
      "apps/api/src/modules/catalogue/repositories/certificate.repository.ts#CertificateRepository.findDueToExpire(tx)",
    ],
  },
  "apps/api/src/modules/catalogue/repositories/certificate.repository.ts#CertificateRepository.findDueToExpire(tx)": {
    statements: [
      { src: "`SELECT id, tenant_id FROM certificates WHERE status='verified' AND valid_until IS NOT NULL AND valid_until < ${civilDayOfSql('$1')} AND deleted_at IS NULL ORDER BY valid_until ASC LIMIT $2 FOR UPDATE SKIP LOCKED`", sql: ["SELECT id, tenant_id FROM certificates WHERE status='verified' AND valid_until IS NOT NULL AND valid_until < ((($1)::timestamptz AT TIME ZONE 'Asia/Kolkata')::date) AND deleted_at IS NULL ORDER BY valid_until ASC LIMIT $2 FOR UPDATE SKIP LOCKED"], note: "civilDayOfSql('$1') from core/time/civil-day.ts, with INDIA_ZONE = 'Asia/Kolkata'" },
    ],
    calls: [],
  },
  "apps/api/src/modules/communication/jobs/broadcast-schedule.cadence-job.ts#BroadcastScheduleCadenceJob.tick(tx)": {
    statements: [
    ],
    calls: [
      "apps/api/src/modules/communication/repositories/broadcast.repository.ts#BroadcastRepository.claimDue(tx)",
      "apps/api/src/modules/communication/repositories/broadcast.repository.ts#BroadcastRepository.templateGaps(tx)",
      "apps/api/src/modules/communication/repositories/broadcast.repository.ts#BroadcastRepository.roleKnown(tx)",
      "apps/api/src/modules/communication/repositories/broadcast.repository.ts#BroadcastRepository.updateScheduleState(tx)",
      "apps/api/src/core/audit/audit.writer.ts#AuditWriter.write(tx)",
      "apps/api/src/core/outbox/outbox.writer.pg.ts#PgOutboxWriter.write(tx)",
    ],
  },
  "apps/api/src/modules/communication/repositories/broadcast.repository.ts#BroadcastRepository.claimDue(tx)": {
    statements: [
      "`SELECT ${COLS} FROM tenant_broadcasts WHERE id=$1 AND tenant_id=$2 AND status='scheduled' AND scheduled_at <= $3 AND deleted_at IS NULL FOR UPDATE SKIP LOCKED`",
    ],
    calls: [],
  },
  "apps/api/src/modules/communication/repositories/broadcast.repository.ts#BroadcastRepository.templateGaps(tx)": {
    statements: [
      "`SELECT broadcast_template_gaps($1::uuid) AS gaps`",
    ],
    calls: [],
  },
  "apps/api/src/modules/communication/repositories/broadcast.repository.ts#BroadcastRepository.roleKnown(tx)": {
    statements: [
      "`SELECT broadcast_role_known($1) AS ok`",
    ],
    calls: [],
  },
  "apps/api/src/modules/communication/repositories/broadcast.repository.ts#BroadcastRepository.updateScheduleState(tx)": {
    statements: [
      "`UPDATE tenant_broadcasts SET status=$3, queued_at=$4, failed_at=$5, failure_reason=$6, updated_at=now() WHERE id=$1 AND tenant_id=$2 AND deleted_at IS NULL`",
    ],
    calls: [],
  },
  "apps/api/src/core/audit/audit.writer.ts#AuditWriter.write(tx)": {
    statements: [
      "`INSERT INTO audit_log ${COLS} VALUES ${VALS}`",
    ],
    calls: [],
  },
  "apps/api/src/modules/communication/jobs/held-release.cadence-job.ts#HeldReleaseCadenceJob.tick(tx)": {
    statements: [
    ],
    calls: [
      "apps/api/src/modules/communication/repositories/notification.repository.ts#NotificationRepository.claimHeld(x)",
      "apps/api/src/modules/communication/services/notification.service.ts#NotificationService.releaseHeld(tx)",
    ],
  },
  "apps/api/src/modules/communication/repositories/notification.repository.ts#NotificationRepository.claimHeld(x)": {
    statements: [
      { src: "`SELECT ${COLS} FROM notifications WHERE id = $1 AND ${AT('$2')} AND status = 'suppressed' AND suppressed_reason = 'quiet_hours' AND held_until <= $3 FOR UPDATE SKIP LOCKED`", sql: ["SELECT id, tenant_id, user_id, event_code, channel, template_id, template_version_id, language_code, payload, status, provider_msg_ref, cost_minor, batched_into, created_at, sent_at, read_at, delivered_at, failed_at, failure_reason, suppressed_reason, held_until, released_at, fanout_key, attempts, next_attempt_at FROM notifications WHERE id = $1 AND created_at >= $2::timestamptz AND created_at < $2::timestamptz + interval '1 millisecond' AND status = 'suppressed' AND suppressed_reason = 'quiet_hours' AND held_until <= $3 FOR UPDATE SKIP LOCKED"], note: "COLS and AT(param) are notification.repository.ts constants (lines 20, 30), expanded here" },
    ],
    calls: [],
  },
  "apps/api/src/modules/communication/services/notification.service.ts#NotificationService.releaseHeld(tx)": {
    statements: [
    ],
    calls: [
      "apps/api/src/modules/communication/repositories/notification-event.repository.ts#NotificationEventRepository.getByCode(tx)",
      "apps/api/src/modules/communication/repositories/notification-preference.repository.ts#NotificationPreferenceRepository.mapForUsers(tx)",
      "apps/api/src/modules/communication/repositories/quiet-hours.repository.ts#QuietHoursRepository.mapForUsers(tx)",
      "apps/api/src/modules/communication/repositories/quiet-hours.repository.ts#QuietHoursRepository.tenantContext(x)",
      "apps/api/src/modules/communication/repositories/notification.repository.ts#NotificationRepository.updateReleased(x)",
      "apps/api/src/modules/communication/services/notification.service.ts#NotificationService.promotionalConsent(tx)",
      "apps/api/src/modules/communication/repositories/notification.repository.ts#NotificationRepository.profilesFor(tx)",
      "apps/api/src/modules/communication/repositories/notification-template.repository.ts#NotificationTemplateRepository.tenantLanguageOrder(tx)",
      "apps/api/src/modules/communication/services/notification.service.ts#NotificationService.resolveTemplate(tx)",
      "apps/api/src/modules/communication/services/notification.service.ts#NotificationService.dispatchInto(tx)",
      "apps/api/src/modules/communication/services/notification.service.ts#NotificationService.flush(tx)",
    ],
  },
  "apps/api/src/modules/communication/repositories/notification.repository.ts#NotificationRepository.updateReleased(x)": {
    statements: [
      { src: "`UPDATE notifications SET status=$3, sent_at=$4, provider_msg_ref=$5, cost_minor=$6, failed_at=$7, failure_reason=$8, suppressed_reason=$9, held_until=$10, released_at=$11, template_id=$12, template_version_id=$13, language_code=$14, next_attempt_at=$15 WHERE id=$1 AND ${AT('$2')}`", sql: ["UPDATE notifications SET status=$3, sent_at=$4, provider_msg_ref=$5, cost_minor=$6, failed_at=$7, failure_reason=$8, suppressed_reason=$9, held_until=$10, released_at=$11, template_id=$12, template_version_id=$13, language_code=$14, next_attempt_at=$15 WHERE id=$1 AND created_at >= $2::timestamptz AND created_at < $2::timestamptz + interval '1 millisecond'"], note: "COLS and AT(param) are notification.repository.ts constants (lines 20, 30), expanded here" },
    ],
    calls: [],
  },
  "apps/api/src/modules/communication/jobs/notification-dispatch.cadence-job.ts#NotificationDispatchCadenceJob.inTx(tx)": {
    statements: [
    ],
    calls: [
      "apps/api/src/modules/communication/jobs/notification-dispatch.cadence-job.ts#NotificationDispatchCadenceJob.tick→inTx#1(tx)",
      "apps/api/src/modules/communication/jobs/notification-dispatch.cadence-job.ts#NotificationDispatchCadenceJob.tick→inTx#2(tx)",
    ],
  },
  "apps/api/src/modules/communication/jobs/notification-dispatch.cadence-job.ts#NotificationDispatchCadenceJob.tick→inTx#1(tx)": {
    statements: [
    ],
    calls: [
      "apps/api/src/modules/communication/repositories/notification.repository.ts#NotificationRepository.claimDue(x)",
      "apps/api/src/modules/communication/services/notification.service.ts#NotificationService.prepareDispatch(tx)",
    ],
  },
  "apps/api/src/modules/communication/repositories/notification.repository.ts#NotificationRepository.claimDue(x)": {
    statements: [
      { src: "`SELECT ${COLS} FROM notifications WHERE id = $1 AND ${AT('$2')} AND next_attempt_at IS NOT NULL AND next_attempt_at <= $3 AND status IN ('queued', 'failed') FOR UPDATE SKIP LOCKED`", sql: ["SELECT id, tenant_id, user_id, event_code, channel, template_id, template_version_id, language_code, payload, status, provider_msg_ref, cost_minor, batched_into, created_at, sent_at, read_at, delivered_at, failed_at, failure_reason, suppressed_reason, held_until, released_at, fanout_key, attempts, next_attempt_at FROM notifications WHERE id = $1 AND created_at >= $2::timestamptz AND created_at < $2::timestamptz + interval '1 millisecond' AND next_attempt_at IS NOT NULL AND next_attempt_at <= $3 AND status IN ('queued', 'failed') FOR UPDATE SKIP LOCKED"], note: "COLS and AT(param) are notification.repository.ts constants (lines 20, 30), expanded here" },
    ],
    calls: [],
  },
  "apps/api/src/modules/communication/services/notification.service.ts#NotificationService.prepareDispatch(tx)": {
    statements: [
      "`SELECT 1 FROM email_suppressions WHERE address_hash = $1`",
    ],
    calls: [
      "apps/api/src/modules/communication/repositories/notification.repository.ts#NotificationRepository.updateDispatched(x)",
      "apps/api/src/modules/communication/services/notification.service.ts#NotificationService.flush(tx)",
      "apps/api/src/modules/communication/repositories/notification-template.repository.ts#NotificationTemplateRepository.versionForDispatch(x)",
      "apps/api/src/modules/communication/repositories/notification.repository.ts#NotificationRepository.contactFor(x)",
      "apps/api/src/modules/communication/repositories/notification-event.repository.ts#NotificationEventRepository.getByCode(tx)",
      "apps/api/src/modules/communication/services/notification.service.ts#NotificationService.tenantSenderFor(tx)",
      "apps/api/src/modules/communication/services/notification.service.ts#NotificationService.footerLine(tx)",
      "apps/api/src/modules/communication/repositories/notification.repository.ts#NotificationRepository.tenantDisplayName(x)",
    ],
  },
  "apps/api/src/modules/communication/repositories/notification.repository.ts#NotificationRepository.updateDispatched(x)": {
    statements: [
      { src: "`UPDATE notifications SET status=$3, sent_at=$4, provider_msg_ref=$5, cost_minor=$6, failed_at=$7, failure_reason=$8, attempts=$9, next_attempt_at=$10, suppressed_reason=$11 WHERE id=$1 AND ${AT('$2')}`", sql: ["UPDATE notifications SET status=$3, sent_at=$4, provider_msg_ref=$5, cost_minor=$6, failed_at=$7, failure_reason=$8, attempts=$9, next_attempt_at=$10, suppressed_reason=$11 WHERE id=$1 AND created_at >= $2::timestamptz AND created_at < $2::timestamptz + interval '1 millisecond'"], note: "COLS and AT(param) are notification.repository.ts constants (lines 20, 30), expanded here" },
    ],
    calls: [],
  },
  "apps/api/src/modules/communication/repositories/notification-template.repository.ts#NotificationTemplateRepository.versionForDispatch(x)": {
    statements: [
      "`SELECT v.id AS version_id, v.version_no, v.template_id AS id, v.event_code, v.channel, v.language_code, v.tenant_id, v.subject, v.body, v.provider_template_ref, true AS is_active, v.created_at FROM notification_template_versions v WHERE v.id = $1 AND v.deleted_at IS NULL`",
    ],
    calls: [],
  },
  "apps/api/src/modules/communication/repositories/notification.repository.ts#NotificationRepository.contactFor(x)": {
    statements: [
      "`SELECT NULLIF(btrim(phone), '') AS phone, NULLIF(btrim(email), '') AS email, (email_verified_at IS NOT NULL) AS email_verified FROM users WHERE id = $1 AND deleted_at IS NULL`",
    ],
    calls: [],
  },
  "apps/api/src/modules/communication/services/notification.service.ts#NotificationService.tenantSenderFor(tx)": {
    statements: [
    ],
    calls: [
      "apps/api/src/modules/communication/repositories/tenant-sender.repository.ts#TenantSenderRepository.verifiedFor(x)",
    ],
  },
  "apps/api/src/modules/communication/repositories/tenant-sender.repository.ts#TenantSenderRepository.verifiedFor(x)": {
    statements: [
      "`SELECT ${COLS} FROM tenant_messaging_senders WHERE tenant_id = $1 AND channel = $2 AND status = 'verified'`",
    ],
    calls: [],
  },
  "apps/api/src/modules/communication/services/notification.service.ts#NotificationService.footerLine(tx)": {
    statements: [
    ],
    calls: [
      "apps/api/src/core/i18n/ui-message.repository.ts#UiMessageRepository.mapsUnder(x)",
    ],
  },
  "apps/api/src/core/i18n/ui-message.repository.ts#UiMessageRepository.mapsUnder(x)": {
    statements: [
      "sql",
    ],
    calls: [],
  },
  "apps/api/src/modules/communication/repositories/notification.repository.ts#NotificationRepository.tenantDisplayName(x)": {
    statements: [
      "`SELECT display_name FROM tenants WHERE id = $1`",
    ],
    calls: [],
  },
  "apps/api/src/modules/communication/jobs/notification-dispatch.cadence-job.ts#NotificationDispatchCadenceJob.tick→inTx#2(tx)": {
    statements: [
    ],
    calls: [
      "apps/api/src/modules/communication/services/notification.service.ts#NotificationService.settleDispatch(tx)",
    ],
  },
  "apps/api/src/modules/communication/services/notification.service.ts#NotificationService.settleDispatch(tx)": {
    statements: [
    ],
    calls: [
      "apps/api/src/modules/communication/repositories/notification.repository.ts#NotificationRepository.lockLeased(x)",
      "apps/api/src/modules/communication/repositories/notification-event.repository.ts#NotificationEventRepository.getByCode(tx)",
      "apps/api/src/modules/communication/services/notification.service.ts#NotificationService.onFinalFailure(x)",
      "apps/api/src/modules/communication/repositories/notification.repository.ts#NotificationRepository.updateDispatched(x)",
      "apps/api/src/modules/communication/services/notification.service.ts#NotificationService.flush(tx)",
    ],
  },
  "apps/api/src/modules/communication/repositories/notification.repository.ts#NotificationRepository.lockLeased(x)": {
    statements: [
      { src: "`SELECT ${COLS} FROM notifications WHERE id = $1 AND ${AT('$2')} AND status = 'queued' AND attempts = $3 FOR UPDATE`", sql: ["SELECT id, tenant_id, user_id, event_code, channel, template_id, template_version_id, language_code, payload, status, provider_msg_ref, cost_minor, batched_into, created_at, sent_at, read_at, delivered_at, failed_at, failure_reason, suppressed_reason, held_until, released_at, fanout_key, attempts, next_attempt_at FROM notifications WHERE id = $1 AND created_at >= $2::timestamptz AND created_at < $2::timestamptz + interval '1 millisecond' AND status = 'queued' AND attempts = $3 FOR UPDATE"], note: "COLS and AT(param) are notification.repository.ts constants (lines 20, 30), expanded here" },
    ],
    calls: [],
  },
  "apps/api/src/modules/communication/services/notification.service.ts#NotificationService.onFinalFailure(x)": {
    statements: [
    ],
    calls: [
      "apps/api/src/modules/communication/services/notification.service.ts#NotificationService.routineSmsFallback(tx)",
    ],
  },
  "apps/api/src/modules/communication/services/notification.service.ts#NotificationService.routineSmsFallback(tx)": {
    statements: [
    ],
    calls: [
      "apps/api/src/modules/communication/repositories/notification-preference.repository.ts#NotificationPreferenceRepository.mapForUsers(tx)",
      "apps/api/src/modules/communication/repositories/quiet-hours.repository.ts#QuietHoursRepository.mapForUsers(tx)",
      "apps/api/src/modules/communication/repositories/quiet-hours.repository.ts#QuietHoursRepository.tenantContext(x)",
      "apps/api/src/modules/communication/repositories/notification.repository.ts#NotificationRepository.hasSibling(x)",
      "apps/api/src/modules/communication/repositories/notification.repository.ts#NotificationRepository.profilesFor(tx)",
      "apps/api/src/modules/communication/repositories/notification-template.repository.ts#NotificationTemplateRepository.tenantLanguageOrder(tx)",
      "apps/api/src/modules/communication/services/notification.service.ts#NotificationService.recordSuppressed(tx)",
      "apps/api/src/modules/communication/services/notification.service.ts#NotificationService.deliver(tx)",
    ],
  },
  "apps/api/src/modules/communication/repositories/notification.repository.ts#NotificationRepository.hasSibling(x)": {
    statements: [
      "`SELECT 1 FROM notifications WHERE user_id = $1 AND fanout_key = $2 AND channel = $3 AND suppressed_reason IS DISTINCT FROM 'routine_collapsed' AND created_at >= $4::timestamptz - interval '1 day' AND created_at < ${NOT_FUTURE} LIMIT 1`",
    ],
    calls: [],
  },
  "apps/api/src/modules/equipment/jobs/booking-confirm-timeout.job.ts#BookingConfirmTimeoutJob.run(tx)": {
    statements: [
    ],
    calls: [
      "apps/api/src/modules/equipment/repositories/equipment-booking.repository.ts#EquipmentBookingRepository.findDueToTimeout(tx)",
    ],
  },
  "apps/api/src/modules/equipment/repositories/equipment-booking.repository.ts#EquipmentBookingRepository.findDueToTimeout(tx)": {
    statements: [
      "`SELECT b.id, b.tenant_id FROM equipment_bookings b WHERE b.status IN ('requested','quoted') AND b.scheduled_at < $1 AND b.deleted_at IS NULL ORDER BY b.scheduled_at LIMIT $2`",
    ],
    calls: [],
  },
  "apps/api/src/modules/logistics/jobs/rc-expiry-parking.job.ts#RcExpiryParkingJob.run(exec)": {
    statements: [
    ],
    calls: [
      "apps/api/src/modules/logistics/repositories/vehicle.repository.ts#VehicleRepository.rcInvalidActive(exec)",
      "apps/api/src/modules/logistics/repositories/vehicle.repository.ts#VehicleRepository.park(exec)",
    ],
  },
  "apps/api/src/modules/logistics/repositories/vehicle.repository.ts#VehicleRepository.rcInvalidActive(exec)": {
    statements: [
      "`SELECT v.id, v.tenant_id, v.reg_no, d.status AS rc_status, d.valid_until FROM vehicles v JOIN kyc_documents d ON d.id = v.rc_doc_id AND d.deleted_at IS NULL WHERE v.is_active = true AND v.deleted_at IS NULL AND ( (d.status = 'verified' AND d.valid_until IS NOT NULL AND d.valid_until < current_date) OR d.status = 'rejected' ) ORDER BY v.id LIMIT $1`",
    ],
    calls: [],
  },
  "apps/api/src/modules/logistics/repositories/vehicle.repository.ts#VehicleRepository.park(exec)": {
    statements: [
      "`UPDATE vehicles SET is_active=false, updated_at=now() WHERE id=$1 AND is_active=true`",
    ],
    calls: [],
  },
  "apps/api/src/modules/logistics/jobs/village-run-consolidation.job.ts#VillageRunConsolidationJob.run(exec)": {
    statements: [
    ],
    calls: [
      "apps/api/src/modules/logistics/repositories/delivery-route.repository.ts#DeliveryRouteRepository.findActiveByWeekday(exec)",
    ],
  },
  "apps/api/src/modules/logistics/repositories/delivery-route.repository.ts#DeliveryRouteRepository.findActiveByWeekday(exec)": {
    statements: [
      "`SELECT id, tenant_id, default_name, vehicle_id, consolidation_user_id FROM delivery_routes WHERE status = 'active' AND run_weekday = $1 AND deleted_at IS NULL ORDER BY id LIMIT $2`",
    ],
    calls: [],
  },
  "apps/api/src/modules/memberships/jobs/membership-renewals.job.ts#MembershipRenewalsJob.run(tx)": {
    statements: [
    ],
    calls: [
      "apps/api/src/modules/memberships/repositories/user-membership.repository.ts#UserMembershipRepository.findDueForLapse(tx)",
    ],
  },
  "apps/api/src/modules/memberships/repositories/user-membership.repository.ts#UserMembershipRepository.findDueForLapse(tx)": {
    statements: [
      "`SELECT id, tenant_id FROM user_memberships WHERE deleted_at IS NULL AND current_period_end IS NOT NULL AND ((status = 'active' AND current_period_end < $1::date) OR (status = 'past_due' AND current_period_end < $1::date - $2::int)) ORDER BY current_period_end, id LIMIT $3`",
    ],
    calls: [],
  },
  "apps/api/src/modules/payments/jobs/payout-batch-expiry.job.ts#PayoutBatchExpiryJob.run(tx)": {
    statements: [
    ],
    calls: [
      "apps/api/src/modules/payments/repositories/payout-batch.repository.ts#PayoutBatchRepository.findDueForExpiry(tx)",
    ],
  },
  "apps/api/src/modules/payments/repositories/payout-batch.repository.ts#PayoutBatchRepository.findDueForExpiry(tx)": {
    statements: [
      "`SELECT id::text AS id, tenant_id::text AS tenant_id FROM payout_batches WHERE status = 'pending_approval' AND tenant_id IS NOT NULL AND cut_off_at IS NOT NULL AND cut_off_at <= now() ORDER BY cut_off_at ASC, id ASC LIMIT $1`",
    ],
    calls: [],
  },
  "apps/api/src/modules/payments/jobs/payout-batch-stall-release.job.ts#PayoutBatchStallReleaseJob.run(tx)": {
    statements: [
    ],
    calls: [
      "apps/api/src/modules/payments/repositories/payout-batch.repository.ts#PayoutBatchRepository.findStalledForRelease(tx)",
    ],
  },
  "apps/api/src/modules/payments/repositories/payout-batch.repository.ts#PayoutBatchRepository.findStalledForRelease(tx)": {
    statements: [
      "`SELECT b.id::text AS id, b.tenant_id::text AS tenant_id FROM payout_batches b WHERE b.status IN ('approved', 'executing') AND b.tenant_id IS NOT NULL AND b.execute_at IS NOT NULL AND now() > b.execute_at + interval '72 hours' AND EXISTS (SELECT 1 FROM payouts p WHERE p.batch_id = b.id AND p.status = 'queued' AND p.auto_attempts = 0 AND p.gateway_payout_id IS NULL AND p.failure_code IS NULL AND p.failure_reason IS NULL AND p.next_retry_at IS NULL) ORDER BY b.execute_at ASC, b.id ASC LIMIT $1`",
    ],
    calls: [],
  },
  "apps/api/src/modules/payments/jobs/payout-reconciliation.job.ts#PayoutReconciliationJob.run(tx)": {
    statements: [
    ],
    calls: [
      "apps/api/src/modules/payments/repositories/payout.repository.ts#PayoutRepository.findStaleProcessing(systemTx)",
    ],
  },
  "apps/api/src/modules/payments/repositories/payout.repository.ts#PayoutRepository.findStaleProcessing(systemTx)": {
    statements: [
      "`SELECT id::text AS id, tenant_id::text AS tenant_id FROM payouts WHERE status = 'processing' AND updated_at <= now() - make_interval(mins => $1) ORDER BY updated_at ASC, id ASC LIMIT $2`",
    ],
    calls: [],
  },
  "apps/api/src/modules/payments/jobs/payout-execution.job.ts#PayoutExecutionJob.run(tx)": {
    statements: [
    ],
    calls: [
      "apps/api/src/modules/payments/repositories/payout.repository.ts#PayoutRepository.claimQueued(systemTx)",
    ],
  },
  "apps/api/src/modules/payments/repositories/payout.repository.ts#PayoutRepository.claimQueued(systemTx)": {
    statements: [
      "`UPDATE payouts SET status='processing', updated_at=now() WHERE id IN ( SELECT p.id FROM payouts p WHERE p.status='queued' AND (p.batch_id IS NULL OR EXISTS (SELECT 1 FROM payout_batches b WHERE b.id = p.batch_id AND b.status IN ('approved','executing') AND (b.execute_at IS NULL OR b.execute_at <= now()))) -- PC-56 FOLLOW-1a (0257): the destination must pass the ₹1 gate — the trigger refuses it otherwise. Read through -- 0257's definer lookup: this runs as kv_relay, which holds no privilege on bank_accounts (0078) and must not. AND kv_payout_destination_verified(p.bank_account_id) -- PC-56 FOLLOW-1a · FOUND ON THE WAY: a payout the W145 console requeued (failed -> queued, batch_id cleared, -- next_retry_at = its backoff, 0143) was claimed again on the very next tick here — a loop, not a backoff. The -- batch claims always respected it; the claim that actually moves the money now does too. Refuses more only. AND (p.next_retry_at IS NULL OR p.next_retry_at <= now()) -- PC-56 TENANT-7d-money (0174): a purpose whose lookup meta declares rides_batch (course_royalty) is NEVER -- claimed unbatched — the trigger would refuse it anyway; this is the manners, as above. AND (p.batch_id IS NOT NULL OR NOT EXISTS (SELECT 1 FROM lookup_values lv WHERE lv.id = p.purpose_id AND COALESCE((lv.meta->>'rides_batch')::boolean, false))) ORDER BY p.priority ASC, p.created_at ASC FOR UPDATE SKIP LOCKED LIMIT $1) RETURNING id, tenant_id`",
    ],
    calls: [],
  },
  "apps/api/src/modules/payments/jobs/settlement-statements.job.ts#SettlementStatementsJob.run(tx)": {
    statements: [
    ],
    calls: [
      "apps/api/src/modules/payments/repositories/settlement-line.repository.ts#SettlementLineRepository.findSellersWithOpenLines(tx)",
    ],
  },
  "apps/api/src/modules/payments/repositories/settlement-line.repository.ts#SettlementLineRepository.findSellersWithOpenLines(tx)": {
    statements: [
      "`SELECT DISTINCT tenant_id, seller_user_id FROM settlement_lines WHERE statement_id IS NULL AND created_at >= ($1::date::timestamp AT TIME ZONE 'Asia/Kolkata') AND created_at < ($2::date::timestamp AT TIME ZONE 'Asia/Kolkata') ORDER BY tenant_id, seller_user_id LIMIT $3`",
    ],
    calls: [],
  },
  "apps/api/src/modules/payments/services/payout-batch.service.ts#PayoutBatchService.withTx(tx)": {
    statements: [
    ],
    calls: [
      "apps/api/src/modules/payments/services/payout-batch.service.ts#PayoutBatchService.closeFinished→withTx#1(tx)",
      "apps/api/src/modules/payments/services/payout-batch.service.ts#PayoutBatchService.closeFinished→withTx#2(tx)",
    ],
  },
  "apps/api/src/modules/payments/services/payout-batch.service.ts#PayoutBatchService.closeFinished→withTx#1(tx)": {
    statements: [
    ],
    calls: [
      "apps/api/src/modules/payments/repositories/payout-batch.repository.ts#PayoutBatchRepository.closeCandidates(tx)",
    ],
  },
  "apps/api/src/modules/payments/repositories/payout-batch.repository.ts#PayoutBatchRepository.closeCandidates(tx)": {
    statements: [
      "`SELECT id::text AS id FROM payout_batches WHERE status IN ('approved','executing') AND (execute_at IS NULL OR execute_at <= now()) ORDER BY created_at ASC LIMIT $1`",
    ],
    calls: [],
  },
  "apps/api/src/modules/payments/services/payout-batch.service.ts#PayoutBatchService.closeFinished→withTx#2(tx)": {
    statements: [
    ],
    calls: [
      "apps/api/src/modules/payments/repositories/payout-batch.repository.ts#PayoutBatchRepository.lockForClose(tx)",
      "apps/api/src/modules/payments/repositories/payout-batch.repository.ts#PayoutBatchRepository.itemsForClose(tx)",
      "apps/api/src/modules/payments/repositories/payout-batch.repository.ts#PayoutBatchRepository.update(tx)",
      "apps/api/src/modules/payments/events/payments.publisher.ts#PaymentsPublisher.batchExecuted(tx)",
    ],
  },
  "apps/api/src/modules/payments/repositories/payout-batch.repository.ts#PayoutBatchRepository.lockForClose(tx)": {
    statements: [
      "`SELECT ${COLS}, now() AS db_now FROM payout_batches WHERE id=$1 FOR UPDATE SKIP LOCKED`",
    ],
    calls: [],
  },
  "apps/api/src/modules/payments/repositories/payout-batch.repository.ts#PayoutBatchRepository.itemsForClose(tx)": {
    statements: [
      "`SELECT status::text AS status, count(*)::text AS n, COALESCE(SUM(amount_minor),0)::text AS s FROM payouts WHERE batch_id=$1 GROUP BY status`",
    ],
    calls: [],
  },
  "apps/api/src/modules/payments/repositories/payout-batch.repository.ts#PayoutBatchRepository.update(tx)": {
    statements: [
      "`UPDATE payout_batches SET total_minor=$2, count=$3, status=$4, executed_at=$5, updated_at=now() WHERE id=$1`",
    ],
    calls: [],
  },
  "apps/api/src/modules/payments/events/payments.publisher.ts#PaymentsPublisher.batchExecuted(tx)": {
    statements: [
    ],
    calls: [
      "apps/api/src/core/outbox/outbox.writer.pg.ts#PgOutboxWriter.write(tx)",
    ],
  },
  "apps/api/src/modules/promotions/jobs/festival-campaign-scheduler.job.ts#FestivalCampaignSchedulerJob.run(tx)": {
    statements: [
    ],
    calls: [
      "apps/api/src/modules/promotions/repositories/promotion.repository.ts#PromotionRepository.findFestivalToggles(tx)",
    ],
  },
  "apps/api/src/modules/promotions/repositories/promotion.repository.ts#PromotionRepository.findFestivalToggles(tx)": {
    statements: [
      "`SELECT id, tenant_id FROM promotions WHERE promo_type = 'festival' AND paused_at IS NULL AND deleted_at IS NULL AND is_active <> ($1::timestamptz BETWEEN starts_at AND ends_at AND NOT (budget_minor IS NOT NULL AND spent_minor >= budget_minor)) ORDER BY id LIMIT $2 FOR UPDATE SKIP LOCKED`",
    ],
    calls: [],
  },
  "apps/api/src/modules/promotions/jobs/promo-budget-watch.job.ts#PromoBudgetWatchJob.run(tx)": {
    statements: [
    ],
    calls: [
      "apps/api/src/modules/promotions/repositories/promotion.repository.ts#PromotionRepository.findBudgetExhausted(tx)",
    ],
  },
  "apps/api/src/modules/promotions/repositories/promotion.repository.ts#PromotionRepository.findBudgetExhausted(tx)": {
    statements: [
      "`SELECT id, tenant_id FROM promotions WHERE is_active = true AND budget_minor IS NOT NULL AND spent_minor >= budget_minor ORDER BY id LIMIT $1 FOR UPDATE SKIP LOCKED`",
    ],
    calls: [],
  },
  "apps/api/src/modules/reviews/jobs/review-prompts.job.ts#ReviewPromptsJob.run(tx)": {
    statements: [
    ],
    calls: [
      "apps/api/src/modules/reviews/repositories/review.repository.ts#ReviewRepository.dueTenants(tx)",
      "apps/api/src/modules/reviews/repositories/review.repository.ts#ReviewRepository.findDueForPrompt(tx)",
      "apps/api/src/modules/reviews/repositories/review.repository.ts#ReviewRepository.markPrompted(tx)",
      "apps/api/src/modules/reviews/repositories/review.repository.ts#ReviewRepository.windows(tx)",
      "apps/api/src/modules/reviews/repositories/review.repository.ts#ReviewRepository.findDueForReminder(tx)",
      "apps/api/src/modules/reviews/repositories/review.repository.ts#ReviewRepository.markReminded(tx)",
    ],
  },
  "apps/api/src/modules/reviews/repositories/review.repository.ts#ReviewRepository.dueTenants(tx)": {
    statements: [
      "`SELECT DISTINCT tenant_id::text AS t FROM review_eligibility WHERE (prompted_at IS NULL AND created_at >= $1 AND (expires_at IS NULL OR expires_at > $2)) OR (prompted_at IS NOT NULL AND reminded_at IS NULL AND expires_at > $2) LIMIT 1000`",
    ],
    calls: [],
  },
  "apps/api/src/modules/reviews/repositories/review.repository.ts#ReviewRepository.findDueForPrompt(tx)": {
    statements: [
      "`SELECT id, tenant_id, order_id, buyer_user_id, seller_user_id FROM review_eligibility WHERE prompted_at IS NULL AND created_at >= $1 AND (expires_at IS NULL OR expires_at > $3) AND ($4::uuid[] IS NULL OR tenant_id = ANY($4::uuid[])) ORDER BY created_at LIMIT $2 FOR UPDATE SKIP LOCKED`",
    ],
    calls: [],
  },
  "apps/api/src/modules/reviews/repositories/review.repository.ts#ReviewRepository.markPrompted(tx)": {
    statements: [
      "`UPDATE review_eligibility SET prompted_at = $2 WHERE id = ANY($1::uuid[])`",
    ],
    calls: [],
  },
  "apps/api/src/modules/reviews/repositories/review.repository.ts#ReviewRepository.windows(tx)": {
    statements: [
      "WINDOWS_SQL",
    ],
    calls: [],
  },
  "apps/api/src/modules/reviews/repositories/review.repository.ts#ReviewRepository.findDueForReminder(tx)": {
    statements: [
      "`SELECT e.id, e.tenant_id, e.order_id, e.buyer_user_id, e.seller_user_id FROM review_eligibility e WHERE e.prompted_at IS NOT NULL AND e.reminded_at IS NULL AND e.prompted_at <= $1::timestamptz - make_interval(days => $2::int) AND e.expires_at > $1::timestamptz AND ($4::uuid[] IS NULL OR e.tenant_id = ANY($4::uuid[])) AND NOT EXISTS (SELECT 1 FROM reviews r WHERE r.tenant_id = e.tenant_id AND r.order_id = e.order_id) ORDER BY e.expires_at LIMIT $3 FOR UPDATE OF e SKIP LOCKED`",
    ],
    calls: [],
  },
  "apps/api/src/modules/reviews/repositories/review.repository.ts#ReviewRepository.markReminded(tx)": {
    statements: [
      "`UPDATE review_eligibility SET reminded_at = $2 WHERE id = ANY($1::uuid[])`",
    ],
    calls: [],
  },
  "apps/api/src/modules/support/jobs/platform-reply-delivery.cadence-job.ts#PlatformReplyDeliveryCadenceJob.run(tx)": {
    statements: [
    ],
    calls: [
      "apps/api/src/modules/communication/services/notification.service.ts#NotificationService.fanout(tx)",
    ],
  },
  "apps/api/src/modules/tenancy/jobs/renewal-invoices.job.ts#RenewalInvoicesJob.run(tx)": {
    statements: [
    ],
    calls: [
      "apps/api/src/modules/tenancy/repositories/subscription.repository.ts#SubscriptionRepository.findDueToRenew(tx)",
    ],
  },
  "apps/api/src/modules/tenancy/repositories/subscription.repository.ts#SubscriptionRepository.findDueToRenew(tx)": {
    statements: [
      "`SELECT ${COLS} FROM subscriptions WHERE status='active' AND cancel_at_period_end = false AND current_period_end <= $1::date ORDER BY current_period_end LIMIT $2`",
    ],
    calls: [],
  },
  "apps/api/src/modules/tenancy/jobs/saas-billing-cycle.job.ts#SaasBillingCycleJob.run(tx)": {
    statements: [
    ],
    calls: [
      "apps/api/src/modules/tenancy/repositories/subscription.repository.ts#SubscriptionRepository.findPeriodEndedWithDebt(tx)",
    ],
  },
  "apps/api/src/modules/tenancy/repositories/subscription.repository.ts#SubscriptionRepository.findPeriodEndedWithDebt(tx)": {
    statements: [
      { src: "`SELECT ${COLS.split(',').map((c) => `s.${c.trim()}`).join(', ')}, COALESCE((SELECT SUM(i.total_minor - i.paid_minor) FROM saas_invoices i WHERE i.subscription_id = s.id AND i.deleted_at IS NULL AND i.status IN ('issued','partially_paid','overdue') AND i.total_minor > i.paid_minor), 0)::text AS owing_minor FROM subscriptions s WHERE s.status IN ('trialing','active','past_due','paused') AND s.current_period_end <= $1 AND s.deleted_at IS NULL ORDER BY s.current_period_end LIMIT $2 FOR UPDATE OF s SKIP LOCKED`", sql: ["SELECT s.id, s.tenant_id, s.plan_id, s.status, s.billing_cycle, s.price_minor, s.currency_code, s.discount_pct, s.current_period_start, s.current_period_end, s.cancel_at_period_end, s.cancelled_at, s.grace_until, s.grace_started_at, s.created_at, COALESCE((SELECT SUM(i.total_minor - i.paid_minor) FROM saas_invoices i WHERE i.subscription_id = s.id AND i.deleted_at IS NULL AND i.status IN ('issued','partially_paid','overdue') AND i.total_minor > i.paid_minor), 0)::text AS owing_minor FROM subscriptions s WHERE s.status IN ('trialing','active','past_due','paused') AND s.current_period_end <= $1 AND s.deleted_at IS NULL ORDER BY s.current_period_end LIMIT $2 FOR UPDATE OF s SKIP LOCKED"], note: "COLS (subscription.repository.ts:15) prefixed `s.` per column, expanded here; MONEY callee, read only" },
    ],
    calls: [],
  },
  "apps/api/src/modules/tenancy/jobs/saas-billing-cycle.job.ts#SaasBillingCycleJob.overdueFor(tx)": {
    statements: [
    ],
    calls: [
      "apps/api/src/modules/tenancy/repositories/saas-invoice.repository.ts#SaasInvoiceRepository.findOwingPastDue(tx)",
    ],
  },
  "apps/api/src/modules/tenancy/repositories/saas-invoice.repository.ts#SaasInvoiceRepository.findOwingPastDue(tx)": {
    statements: [
      "`SELECT id, tenant_id FROM saas_invoices WHERE status IN ('issued','partially_paid') AND due_date < $1::date ORDER BY due_date LIMIT $2 FOR UPDATE SKIP LOCKED`",
    ],
    calls: [],
  },
  "apps/api/src/modules/tenancy/jobs/trial-expiry.job.ts#TrialExpiryJob.run(tx)": {
    statements: [
    ],
    calls: [
      "apps/api/src/modules/tenancy/repositories/subscription.repository.ts#SubscriptionRepository.findTrialsEnding(tx)",
      "apps/api/src/modules/tenancy/services/billing-notice.service.ts#BillingNoticeService.enrich(tx)",
    ],
  },
  "apps/api/src/modules/tenancy/repositories/subscription.repository.ts#SubscriptionRepository.findTrialsEnding(tx)": {
    statements: [
      "`SELECT ${COLS} FROM subscriptions WHERE status='trialing' AND current_period_end <= $1::date ORDER BY current_period_end LIMIT $2`",
    ],
    calls: [],
  },
  "apps/api/src/modules/tenancy/services/billing-notice.service.ts#BillingNoticeService.enrich(tx)": {
    statements: [
    ],
    calls: [
      "apps/api/src/modules/tenancy/repositories/billing-recipients.repository.ts#BillingRecipientsRepository.holdersOfBillingPermission(tx)",
      "apps/api/src/modules/tenancy/services/billing-notice.service.ts#BillingNoticeService.amountText(tx)",
    ],
  },
  "apps/api/src/modules/tenancy/repositories/billing-recipients.repository.ts#BillingRecipientsRepository.holdersOfBillingPermission(tx)": {
    statements: [
      { src: "`WITH active AS ( SELECT utr.id AS utr_id, utr.role_id, utr.user_id FROM user_tenant_roles utr WHERE utr.tenant_id = $1 AND utr.is_active AND utr.deleted_at IS NULL ), granted AS ( SELECT a.user_id, a.utr_id FROM active a JOIN role_permissions rp ON rp.role_id = a.role_id WHERE rp.permission_code = $2 UNION SELECT a.user_id, a.utr_id FROM active a JOIN staff_permission_overrides spo ON spo.user_tenant_role_id = a.utr_id WHERE spo.permission_code = $2 AND spo.is_granted ), effective AS ( SELECT g.user_id FROM granted g WHERE NOT EXISTS ( SELECT 1 FROM staff_permission_overrides d WHERE d.user_tenant_role_id = g.utr_id AND d.permission_code = $2 AND NOT d.is_granted) ) SELECT DISTINCT e.user_id FROM effective e WHERE NOT ${memberSuspendedSql('$1', 'e.user_id')} ORDER BY e.user_id LIMIT $3`", sql: ["WITH active AS ( SELECT utr.id AS utr_id, utr.role_id, utr.user_id FROM user_tenant_roles utr WHERE utr.tenant_id = $1 AND utr.is_active AND utr.deleted_at IS NULL ), granted AS ( SELECT a.user_id, a.utr_id FROM active a JOIN role_permissions rp ON rp.role_id = a.role_id WHERE rp.permission_code = $2 UNION SELECT a.user_id, a.utr_id FROM active a JOIN staff_permission_overrides spo ON spo.user_tenant_role_id = a.utr_id WHERE spo.permission_code = $2 AND spo.is_granted ), effective AS ( SELECT g.user_id FROM granted g WHERE NOT EXISTS ( SELECT 1 FROM staff_permission_overrides d WHERE d.user_tenant_role_id = g.utr_id AND d.permission_code = $2 AND NOT d.is_granted) ) SELECT DISTINCT e.user_id FROM effective e WHERE NOT EXISTS ( SELECT 1 FROM tenant_member_suspensions kvs WHERE kvs.tenant_id = $1 AND kvs.user_id = e.user_id AND kvs.lifted_at IS NULL AND kvs.deleted_at IS NULL) ORDER BY e.user_id LIMIT $3"], note: "memberSuspendedSql('$1', 'e.user_id') from shared/sql/member-suspension.sql.ts, expanded here" },
    ],
    calls: [],
  },
  "apps/api/src/modules/tenancy/services/billing-notice.service.ts#BillingNoticeService.amountText(tx)": {
    statements: [
    ],
    calls: [
      "apps/api/src/modules/tenancy/repositories/billing-recipients.repository.ts#BillingRecipientsRepository.minorUnits(tx)",
    ],
  },
  "apps/api/src/modules/tenancy/repositories/billing-recipients.repository.ts#BillingRecipientsRepository.minorUnits(tx)": {
    statements: [
      "`SELECT minor_units FROM currencies WHERE code = $1`",
    ],
    calls: [],
  },
  "apps/api/src/modules/tenancy/jobs/usage-limit-alerts.job.ts#UsageLimitAlertsJob.run(tx)": {
    statements: [
    ],
    calls: [
      "apps/api/src/modules/tenancy/services/billing-notice.service.ts#BillingNoticeService.enrich(tx)",
    ],
  },
};
