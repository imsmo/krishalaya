// packages/config/eslint/rules/tenant-guard.allow.js · PC-56 FOLLOW-3 G-1 — THE tenant-guard ALLOW-LIST.
//
// Every entry names the narrowest set of files that may run a raw pg `.query(` (one not obtained through uow.run / replica.forTenant),
// and says WHY. The rule refuses an entry with no reason. Adding a file here is a reviewed decision, not a way to silence the rule:
// a file that is not listed and queries raw is a Law 1 error.
//
// PC-56 FOLLOW-5 L-1: allowances are EXACT. Every named file carries its count in `counts` — the number of raw queries the rule finds
// there with allowances off. One more is an error (`overAllowance`); one fewer is an error too (`staleAllowance`: lower the count).
// A glob stays only where its entry says, in `uncounted`, why a count cannot be exact. See ./allowance.js.
//
// PC-56 FOLLOW-6 R-1: the rule now also sees realm callbacks (G1), the worker's `JobCtx` client (G2, the `contextTypes` option), a
// provider pool behind a conditional (G4) or passed as an argument (G5), and an uncalled `.query` (G6); six kv_relay parameters were
// retyped `Pool` / `PoolClient` (G3). Every new hit is counted below (+106, survey_follow6.md §2).
// kv_relay IS NOT GRANTED EVERYTHING: it is BYPASSRLS, but its privileges are per table and per column (0079 revoked ALL on 62 tables),
// so the entries that say kv_relay are also the files whose statements the N-5 gate EXPLAINs as kv_relay
// (apps/api/test/kv-relay/statements.js; a missing grant fails CI there, not in production).
//
// `follow` marks an entry that allows a TRUE POSITIVE the wave did not fix — the reason says what is wrong, and the FOLLOW item
// owns removing the entry.
'use strict';

module.exports = [
  // ---- the tenancy context itself -------------------------------------------------------------------------------------------
  {
    files: [
      'apps/api/src/core/database/unit-of-work.pg.ts',
      'apps/api/src/core/database/read-replica.pg.ts',
      'apps/api/src/core/database/gov-realm-uow.ts',
      'apps/api/src/core/database/partner-realm-uow.ts',
    ],
    counts: {
      'apps/api/src/core/database/unit-of-work.pg.ts': 6,
      'apps/api/src/core/database/read-replica.pg.ts': 5,
      'apps/api/src/core/database/gov-realm-uow.ts': 5,
      'apps/api/src/core/database/partner-realm-uow.ts': 5,
    },
    reason: 'These ARE the tenancy context (and the gov / partner realm contexts): they take the raw shard pool and set app.tenant_id (or the realm GUC) LOCAL inside a transaction for every caller. Everything else goes through them.',
  },

  // ---- per-request core plumbing that opens its own short transaction and sets app.tenant_id itself ---------------------------
  {
    files: [
      'apps/api/src/core/audit/audit.writer.ts',
      'apps/api/src/core/auth/impersonation.gate.ts',
      'apps/api/src/core/auth/session-posture.guard.ts',
      'apps/api/src/core/feature-flags/flags.service.ts',
      'apps/api/src/core/quota/quota.service.pg.ts',
      'apps/api/src/core/rbac/role-cache.service.ts',
      'apps/api/src/core/idempotency/idempotency.service.pg.ts',
      'apps/api/src/modules/payments/repositories/payout-batch.repository.ts',
    ],
    counts: {
      'apps/api/src/core/audit/audit.writer.ts': 5,
      'apps/api/src/core/auth/impersonation.gate.ts': 7,
      'apps/api/src/core/auth/session-posture.guard.ts': 5,
      'apps/api/src/core/feature-flags/flags.service.ts': 7,
      'apps/api/src/core/quota/quota.service.pg.ts': 10,
      'apps/api/src/core/rbac/role-cache.service.ts': 8,
      'apps/api/src/core/idempotency/idempotency.service.pg.ts': 4,
      'apps/api/src/modules/payments/repositories/payout-batch.repository.ts': 5,
    },
    reason: 'Core request plumbing that runs before/around the unit of work (guards, flags, quota, RBAC cache, audit, idempotency claim) or a read that must not join the caller\'s tx: each opens its own BEGIN … set_config(\'app.tenant_id\', $1, true) … COMMIT — the same shape as read-replica.pg — or touches only tenant-less tables (idempotency_keys, platform feature_flags).',
  },

  // ---- the outbox relay and the in-process job runner (kv_relay, BYPASSRLS by design) ----------------------------------------
  // FOLLOW-5 L-1: the job globs (apps/api/src/**/jobs/**, **/*.job.ts, **/*.cadence-job(s).ts) became the named job files that
  // query raw, each with its count. A NEW job that queries on the runner's pool is added here, by review — like any other file.
  {
    files: [
      'apps/api/src/core/outbox/outbox.dispatcher.ts',
      'apps/api/src/core/jobs/jobs.runner.ts',
      'apps/api/src/core/exports-plane/export-job.repository.ts',
      'apps/api/src/modules/payments/services/payout-batch.service.ts',
      'apps/api/src/core/bulk/jobs/process-pending.job.ts',
      'apps/api/src/core/search/jobs/reindex.job.ts',
      'apps/api/src/modules/ai-governance/jobs/drift-watch.job.ts',
      'apps/api/src/modules/ai-governance/jobs/fairness-audit-monthly.job.ts',
      'apps/api/src/modules/ai-governance/jobs/moderation-notice-delivery.cadence-job.ts',
      'apps/api/src/modules/ambassadors/jobs/payout-run.job.ts',
      'apps/api/src/modules/catalogue/jobs/batch-expiry-alerts.job.ts',
      'apps/api/src/modules/catalogue/jobs/certificate-expiry-alerts.job.ts',
      'apps/api/src/modules/communication/jobs/broadcast-schedule.cadence-job.ts',
      'apps/api/src/modules/communication/jobs/held-release.cadence-job.ts',
      'apps/api/src/modules/communication/jobs/notification-dispatch.cadence-job.ts',
      'apps/api/src/modules/dairy/jobs/d2c-delivery-runs.cadence-job.ts',
      'apps/api/src/modules/dairy/jobs/dairy-cycle-close.cadence-job.ts',
      'apps/api/src/modules/disputes/jobs/seller-response-timeout.job.ts',
      'apps/api/src/modules/disputes/jobs/sla-escalation.job.ts',
      'apps/api/src/modules/equipment/jobs/booking-confirm-timeout.job.ts',
      'apps/api/src/modules/identity/jobs/bank-validation-poll.job.ts',
      'apps/api/src/modules/identity/jobs/desk-proposals-expiry.job.ts',
      'apps/api/src/modules/identity/jobs/kyc-claims-expiry.job.ts',
      'apps/api/src/modules/identity/jobs/kyc-document-expiry.cadence-job.ts',
      'apps/api/src/modules/identity/jobs/kyc-expiry-reminders.cadence-job.ts',
      'apps/api/src/modules/identity/jobs/payout-provider-forget.job.ts',
      'apps/api/src/modules/insights/jobs/insights.jobs.ts',
      'apps/api/src/modules/labour/jobs/wage-run.job.ts',
      'apps/api/src/modules/land-soil-weather/jobs/weather-advisory-push.job.ts',
      'apps/api/src/modules/logistics/jobs/logistics-ops.jobs.ts',
      'apps/api/src/modules/logistics/jobs/ops-alerts.cadence-job.ts',
      'apps/api/src/modules/logistics/jobs/rc-expiry-parking.job.ts',
      'apps/api/src/modules/logistics/jobs/village-run-consolidation.job.ts',
      'apps/api/src/modules/memberships/jobs/agm-pack-render.job.ts',
      'apps/api/src/modules/memberships/jobs/membership-renewals.job.ts',
      'apps/api/src/modules/memberships/jobs/register-import-apply.job.ts',
      'apps/api/src/modules/payments/jobs/payout-batch-expiry.job.ts',
      'apps/api/src/modules/payments/jobs/payout-batch-stall-release.job.ts',
      'apps/api/src/modules/payments/jobs/payout-reconciliation.job.ts',
      'apps/api/src/modules/payments/jobs/payout-execution.job.ts',
      'apps/api/src/modules/payments/jobs/settlement-statements.job.ts',
      'apps/api/src/modules/promotions/jobs/festival-campaign-scheduler.job.ts',
      'apps/api/src/modules/promotions/jobs/promo-budget-watch.job.ts',
      'apps/api/src/modules/reviews/jobs/review-prompts.job.ts',
      'apps/api/src/modules/schemes/jobs/eligibility-sweep.job.ts',
      'apps/api/src/modules/support/jobs/platform-reply-delivery.cadence-job.ts',
      'apps/api/src/modules/support/jobs/sla-breach-escalation.job.ts',
      'apps/api/src/modules/tenancy/jobs/renewal-invoices.job.ts',
      'apps/api/src/modules/tenancy/jobs/saas-billing-cycle.job.ts',
      'apps/api/src/modules/tenancy/jobs/trial-expiry.job.ts',
      'apps/api/src/modules/tenancy/jobs/usage-limit-alerts.job.ts',
      'apps/api/src/modules/tenant-api-keys/jobs/api-key-proposals-expiry.job.ts',
      'apps/api/src/modules/tenant-integrations/jobs/integration-proposals-clock.job.ts',
      'apps/api/src/modules/tenant-integrations/jobs/integration-reverify.job.ts',
      'apps/api/src/core/media/image-processing.job.ts',
      'apps/api/src/modules/communication/repositories/notification.repository.ts',
    ],
    counts: {
      'apps/api/src/core/outbox/outbox.dispatcher.ts': 9,
      'apps/api/src/core/jobs/jobs.runner.ts': 2,
      'apps/api/src/core/exports-plane/export-job.repository.ts': 3,
      'apps/api/src/modules/payments/services/payout-batch.service.ts': 4,
      'apps/api/src/core/bulk/jobs/process-pending.job.ts': 1,
      'apps/api/src/core/search/jobs/reindex.job.ts': 1,
      'apps/api/src/modules/ai-governance/jobs/drift-watch.job.ts': 1,
      'apps/api/src/modules/ai-governance/jobs/fairness-audit-monthly.job.ts': 1,
      'apps/api/src/modules/ai-governance/jobs/moderation-notice-delivery.cadence-job.ts': 12,
      'apps/api/src/modules/ambassadors/jobs/payout-run.job.ts': 1,
      'apps/api/src/modules/catalogue/jobs/batch-expiry-alerts.job.ts': 4,
      'apps/api/src/modules/catalogue/jobs/certificate-expiry-alerts.job.ts': 4,
      'apps/api/src/modules/communication/jobs/broadcast-schedule.cadence-job.ts': 7,
      'apps/api/src/modules/communication/jobs/held-release.cadence-job.ts': 6,
      'apps/api/src/modules/communication/jobs/notification-dispatch.cadence-job.ts': 5,
      'apps/api/src/modules/dairy/jobs/d2c-delivery-runs.cadence-job.ts': 1,
      'apps/api/src/modules/dairy/jobs/dairy-cycle-close.cadence-job.ts': 1,
      'apps/api/src/modules/disputes/jobs/seller-response-timeout.job.ts': 5,
      'apps/api/src/modules/disputes/jobs/sla-escalation.job.ts': 5,
      'apps/api/src/modules/equipment/jobs/booking-confirm-timeout.job.ts': 4,
      'apps/api/src/modules/identity/jobs/bank-validation-poll.job.ts': 1,
      'apps/api/src/modules/identity/jobs/desk-proposals-expiry.job.ts': 1,
      'apps/api/src/modules/identity/jobs/kyc-claims-expiry.job.ts': 1,
      'apps/api/src/modules/identity/jobs/kyc-document-expiry.cadence-job.ts': 1,
      'apps/api/src/modules/identity/jobs/kyc-expiry-reminders.cadence-job.ts': 1,
      'apps/api/src/modules/identity/jobs/payout-provider-forget.job.ts': 4,
      'apps/api/src/modules/insights/jobs/insights.jobs.ts': 1,
      'apps/api/src/modules/labour/jobs/wage-run.job.ts': 1,
      'apps/api/src/modules/land-soil-weather/jobs/weather-advisory-push.job.ts': 1,
      'apps/api/src/modules/logistics/jobs/logistics-ops.jobs.ts': 2,
      'apps/api/src/modules/logistics/jobs/ops-alerts.cadence-job.ts': 1,
      'apps/api/src/modules/logistics/jobs/rc-expiry-parking.job.ts': 7,
      'apps/api/src/modules/logistics/jobs/village-run-consolidation.job.ts': 8,
      'apps/api/src/modules/memberships/jobs/agm-pack-render.job.ts': 1,
      'apps/api/src/modules/memberships/jobs/membership-renewals.job.ts': 4,
      'apps/api/src/modules/memberships/jobs/register-import-apply.job.ts': 1,
      'apps/api/src/modules/payments/jobs/payout-batch-expiry.job.ts': 4,   // PC-56 FOLLOW-17b E-1: BEGIN, the findDueForExpiry hand-off, COMMIT, ROLLBACK
      'apps/api/src/modules/payments/jobs/payout-batch-stall-release.job.ts': 4,   // PC-56 FOLLOW-18 D-1: BEGIN, the findStalledForRelease hand-off, COMMIT, ROLLBACK
      'apps/api/src/modules/payments/jobs/payout-reconciliation.job.ts': 4,   // PC-56 FOLLOW-19 R-2: BEGIN, the findStaleProcessing hand-off, COMMIT, ROLLBACK
      'apps/api/src/modules/payments/jobs/payout-execution.job.ts': 4,
      'apps/api/src/modules/payments/jobs/settlement-statements.job.ts': 4,
      'apps/api/src/modules/promotions/jobs/festival-campaign-scheduler.job.ts': 4,
      'apps/api/src/modules/promotions/jobs/promo-budget-watch.job.ts': 4,
      'apps/api/src/modules/reviews/jobs/review-prompts.job.ts': 6,
      'apps/api/src/modules/schemes/jobs/eligibility-sweep.job.ts': 1,
      'apps/api/src/modules/support/jobs/platform-reply-delivery.cadence-job.ts': 12,
      'apps/api/src/modules/support/jobs/sla-breach-escalation.job.ts': 1,
      'apps/api/src/modules/tenancy/jobs/renewal-invoices.job.ts': 4,
      'apps/api/src/modules/tenancy/jobs/saas-billing-cycle.job.ts': 9,
      'apps/api/src/modules/tenancy/jobs/trial-expiry.job.ts': 5,
      'apps/api/src/modules/tenancy/jobs/usage-limit-alerts.job.ts': 9,
      'apps/api/src/modules/tenant-api-keys/jobs/api-key-proposals-expiry.job.ts': 1,
      'apps/api/src/modules/tenant-integrations/jobs/integration-proposals-clock.job.ts': 1,
      'apps/api/src/modules/tenant-integrations/jobs/integration-reverify.job.ts': 1,
      'apps/api/src/core/media/image-processing.job.ts': 4,
      'apps/api/src/modules/communication/repositories/notification.repository.ts': 2,
    },
    reason: 'kv_relay jobs: the outbox relay and the ScheduledJobsRunner hand every job a kv_relay pool (BYPASSRLS — core/jobs/scheduled-job.ts). Cross-tenant scans are their nature; per-tenant writes set app.tenant_id on the claimed connection. payout-batch.service.runDue and export-job.repository\'s claim methods are the job-side halves, called only with the runner\'s pool; notification.repository\'s dueForDispatch / heldDue are the dispatch and held-release jobs\' scans, typed `Pool` since FOLLOW-6 G3. BYPASSRLS is NOT every privilege: kv_relay\'s grants are per table and per column, so each statement here is EXPLAINed as kv_relay by the FOLLOW-6 N-5 gate (FOLLOW-6 found two of these jobs refused outright: moderation notices, live reminders).',
  },
  {
    files: [
      'apps/api/src/modules/auctions/repositories/auction.repository.ts',
      'apps/api/src/modules/communication/repositories/broadcast.repository.ts',
      'apps/api/src/modules/education/repositories/live-session.repository.ts',
      'apps/api/src/modules/education/services/live-session.service.ts',
      'apps/api/src/modules/labour/repositories/labour-booking.repository.ts',
      'apps/api/src/modules/logistics/services/pod-review.service.ts',
      'apps/api/src/modules/offers/repositories/listing-offer.repository.ts',
      'apps/api/src/modules/orders/repositories/order.repository.ts',
      'apps/api/src/modules/requirements/repositories/requirement.repository.ts',
      'apps/api/src/modules/tenancy/repositories/setting-governance.repository.ts',
      'apps/api/src/modules/tenancy/repositories/tenant-branding.repository.ts',
      'apps/api/src/modules/tenancy/repositories/tenant-domain.repository.ts',
      'apps/api/src/modules/group-lots/repositories/group-lot.repository.ts',
      'apps/api/src/modules/traceability/repositories/trace-lot.repository.ts',
    ],
    counts: {
      'apps/api/src/modules/auctions/repositories/auction.repository.ts': 1,
      'apps/api/src/modules/communication/repositories/broadcast.repository.ts': 1,
      'apps/api/src/modules/education/repositories/live-session.repository.ts': 1,
      'apps/api/src/modules/education/services/live-session.service.ts': 8,
      'apps/api/src/modules/labour/repositories/labour-booking.repository.ts': 1,
      'apps/api/src/modules/logistics/services/pod-review.service.ts': 1,
      'apps/api/src/modules/offers/repositories/listing-offer.repository.ts': 1,
      'apps/api/src/modules/orders/repositories/order.repository.ts': 1,
      'apps/api/src/modules/requirements/repositories/requirement.repository.ts': 1,
      'apps/api/src/modules/tenancy/repositories/setting-governance.repository.ts': 1,
      'apps/api/src/modules/tenancy/repositories/tenant-branding.repository.ts': 1,
      'apps/api/src/modules/tenancy/repositories/tenant-domain.repository.ts': 1,
      'apps/api/src/modules/group-lots/repositories/group-lot.repository.ts': 1,
      'apps/api/src/modules/traceability/repositories/trace-lot.repository.ts': 1,
    },
    reason: 'kv_relay tenant enumerators: one method each that takes the job runner\'s kv_relay `Pool` parameter and lists WHICH tenants to visit (tenants / a due-row scan); the per-tenant work then runs through uow.run. live-session.service.remindTick claims a reminder row on that pool (8 counts with the `client.query.bind(client)` it hands the outbox writer, FOLLOW-6 G6). group-lot.tenantsWithDueDeadline and trace-lot.tenantsDueForSeal joined in FOLLOW-6 (G3: retyped from a structural `{ query }`). The flagged receiver is that parameter and nothing else in the file; its statements are EXPLAINed as kv_relay by the FOLLOW-6 N-5 gate.',
  },
  {
    // FOLLOW-5 L-1: was the whole app (apps/worker/src/**); these are the worker files that query raw. Worker specs fall to the
    // tests entry below. FOLLOW-6 G2: the rule now sees `JobCtx['client']` (eslint.config.mjs `contextTypes`), so the 13 jobs that
    // query it are named with their counts.
    files: [
      'apps/worker/src/db.ts',
      'apps/worker/src/jobs/webhook-delivery.job.ts',
      'apps/worker/src/jobs/dpdp-erasure-cooling.job.ts',
      'apps/worker/src/jobs/ensure-partitions.job.ts',
      'apps/worker/src/jobs/idempotency-purge.job.ts',
      'apps/worker/src/jobs/media-storage-purge.job.ts',
      'apps/worker/src/jobs/outbox-gauge.job.ts',
      'apps/worker/src/jobs/payout-gateway-recon.job.ts',
      'apps/worker/src/jobs/payout-queue-monitor.job.ts',
      'apps/worker/src/jobs/pending-plan-change.job.ts',
      'apps/worker/src/jobs/recon-internal-balance.job.ts',
      'apps/worker/src/jobs/recon-zero-sum.job.ts',
      'apps/worker/src/jobs/retention-enforcer.job.ts',
      'apps/worker/src/jobs/scheduled-reports.job.ts',
      'apps/worker/src/jobs/support-escalations.job.ts',
    ],
    counts: {
      'apps/worker/src/db.ts': 1,
      'apps/worker/src/jobs/webhook-delivery.job.ts': 12,
      'apps/worker/src/jobs/dpdp-erasure-cooling.job.ts': 3,
      'apps/worker/src/jobs/ensure-partitions.job.ts': 2,
      'apps/worker/src/jobs/idempotency-purge.job.ts': 1,
      'apps/worker/src/jobs/media-storage-purge.job.ts': 7,
      'apps/worker/src/jobs/outbox-gauge.job.ts': 1,
      'apps/worker/src/jobs/payout-gateway-recon.job.ts': 5,
      'apps/worker/src/jobs/payout-queue-monitor.job.ts': 1,
      'apps/worker/src/jobs/pending-plan-change.job.ts': 12,   // PC-56 FOLLOW-10b P-1: +1, the `plan_downgrade_apply` flag read it runs first; FOLLOW-14 F13-3: +2, the owners and the plan names the notice carries (kv_relay; 0149 / 0271)
      'apps/worker/src/jobs/recon-internal-balance.job.ts': 4,
      'apps/worker/src/jobs/recon-zero-sum.job.ts': 4,
      'apps/worker/src/jobs/retention-enforcer.job.ts': 3,
      'apps/worker/src/jobs/scheduled-reports.job.ts': 5,
      'apps/worker/src/jobs/support-escalations.job.ts': 4,
    },
    reason: 'apps/worker connects only as kv_relay (WorkerConfig refuses any other role in production): every job there is a kv_relay job, platform-wide by design (recon, gauges, partitions, retention, purges) or carrying its row\'s tenant_id. kv_relay\'s grants are per table and per column, so each statement is EXPLAINed as kv_relay by the FOLLOW-6 N-5 gate; none is refused there (PC-56 FOLLOW-11 R-2: retention-enforcer no longer deletes notification rows — that table\'s retention is whole-partition drops by the owner-run db/scripts/archive-partitions.js behind `notification_retention`, seeded OFF — so FOLLOW-6 N-3\'s known refusal is gone, and kv_relay gains no DELETE). (PC-56 FOLLOW-10b: pending-plan-change\'s subscription_plan_changes update, M-1, is no longer refused — 0267 grants exactly its columns — and the job reads the flag `plan_downgrade_apply`, seeded OFF, before anything else.)',
  },

  // ---- the realms that are not tenants ---------------------------------------------------------------------------------------
  {
    files: ['apps/admin-api/src/**'],
    reason: 'Law 11: admin-api is the god-mode realm (kv_admin, its own auth). It is platform-wide by definition and has no tenancy context to go through.',
    uncounted: 'The whole realm is tenant-less by law, so every query in it is "raw" by design (590 in 66 files at FOLLOW-5): a count would flag ordinary admin work, not a missed tenant. There is no tenancy context there for a new query to have bypassed.',
  },
  {
    files: [
      'apps/api/src/modules/gov-console/repositories/gov-console.repository.ts',
      'apps/api/src/modules/partner-console/repositories/partner-console.repository.ts',
      'apps/api/src/modules/partner-api/repositories/partner-api.repository.ts',
    ],
    counts: {
      'apps/api/src/modules/gov-console/repositories/gov-console.repository.ts': 34,
      'apps/api/src/modules/partner-console/repositories/partner-console.repository.ts': 41,
      'apps/api/src/modules/partner-api/repositories/partner-api.repository.ts': 11,
    },
    reason: 'Separate realms (government authority, lending partner): their reads go through SECURITY DEFINER functions scoped by the realm membership / consent, opened via gov-realm-uow / partner-realm-uow or their own definer calls — not by a tenant id. FOLLOW-6 G1 counts the callbacks too: inside `withAxis` / `withPartnerSession` the client wears kv_gov / kv_partner (SET LOCAL ROLE) with app.authority_id / app.partner_id set, and the `then` callbacks run as kv_app after RESET ROLE with app.tenant_id set.',
  },

  // ---- before a tenant is known: definer-function lookups ------------------------------------------------------------------
  {
    files: [
      'apps/api/src/core/tenancy-context/tenant-slug-resolver.ts',
      'apps/api/src/core/tenancy-context/storefront-public.read-model.ts',
      'apps/api/src/modules/tenant-api-keys/repositories/api-key.repository.ts',
      'apps/api/src/modules/logistics/services/slot-proposal.service.ts',
      'apps/api/src/modules/logistics/services/cold-chain-ingest.service.ts',
      'apps/api/src/core/webhooks/inbound-webhook.sink.pg.ts',
      'apps/api/src/modules/payments/repositories/payment.repository.ts',
      'apps/api/src/modules/memberships/services/agm-pack.service.ts',
    ],
    counts: {
      'apps/api/src/core/tenancy-context/tenant-slug-resolver.ts': 6,
      'apps/api/src/core/tenancy-context/storefront-public.read-model.ts': 9,
      'apps/api/src/modules/tenant-api-keys/repositories/api-key.repository.ts': 2,
      'apps/api/src/modules/logistics/services/slot-proposal.service.ts': 2,
      'apps/api/src/modules/logistics/services/cold-chain-ingest.service.ts': 10,
      'apps/api/src/core/webhooks/inbound-webhook.sink.pg.ts': 2,
      'apps/api/src/modules/payments/repositories/payment.repository.ts': 1,
      'apps/api/src/modules/memberships/services/agm-pack.service.ts': 1,
    },
    reason: 'Pre-tenant resolution: the tenant is what these calls DISCOVER (slug/host → tenant, public storefront profile, API-key prefix, a public slot-proposal link, a device key, an inbound provider webhook, a payment gateway order, a public AGM-pack id). Each reads through a SECURITY DEFINER function or a tenant-less table; cold-chain-ingest then sets app.tenant_id from the resolved key before writing. FOLLOW-6: payment.repository.contextForGatewayOrder (G4, kv_app writer behind a conditional → payment_context_for_gateway_order, 0206) and agm-pack.service.verify (G5, the kv_app writer handed to the repository → public_agm_pack_verify, 0200) — lint only, no behaviour change.',
  },

  // ---- named platform repositories: tables with no tenant -------------------------------------------------------------------
  {
    files: [
      'apps/api/src/core/health/health.controller.ts',
      'apps/api/src/core/resilience/circuit-event.recorder.ts',
      'apps/api/src/modules/market-intel/read-models/market-settings.read-model.ts',
      'apps/api/src/modules/tenancy/read-models/billing-tax-rate.ts',
      'apps/api/src/core/tenancy-context/storefront-public-stats.job.ts',
    ],
    counts: {
      'apps/api/src/core/health/health.controller.ts': 1,
      'apps/api/src/core/resilience/circuit-event.recorder.ts': 2,
      'apps/api/src/modules/market-intel/read-models/market-settings.read-model.ts': 1,
      'apps/api/src/modules/tenancy/read-models/billing-tax-rate.ts': 1,
      'apps/api/src/core/tenancy-context/storefront-public-stats.job.ts': 1,
    },
    reason: 'Platform tables with no tenant: `SELECT 1`, circuit_events, platform_setting_values, and the platform home\'s precomputed counts (storefront-public-stats.job calls 0204\'s definer refresh_platform_public_stats() on the request tier\'s kv_app WRITER pool, by design — FOLLOW-6 moved it here from the kv_relay jobs entry, where the FOLLOW-5 glob conversion had filed it: the N-5 gate showed kv_relay cannot execute it, and the job never asks it to). There is no tenant to scope by.',
  },
  {
    files: [
      'apps/api/src/modules/payments/read-models/org-wallet.read-model.ts',
      'apps/api/src/modules/payments/read-models/wallet-balance.read-model.ts',
      'apps/api/src/modules/payments/read-models/wallet-insights.read-model.ts',
      'apps/api/src/modules/payments/read-models/wallet-ledger.read-model.ts',
    ],
    counts: {
      'apps/api/src/modules/payments/read-models/org-wallet.read-model.ts': 6,
      'apps/api/src/modules/payments/read-models/wallet-balance.read-model.ts': 1,
      'apps/api/src/modules/payments/read-models/wallet-insights.read-model.ts': 4,
      'apps/api/src/modules/payments/read-models/wallet-ledger.read-model.ts': 2,
    },
    reason: 'The wallet book (wallet_accounts / ledger_transactions / ledger_entries) carries NO row-level policy by design (0014, 0077: the ledger is the wallet service\'s, kv_app holds SELECT only). Isolation is in each query\'s predicate (owner_user_id = caller, or accounts resolved from the context\'s tenantId), as each file\'s header documents.',
  },

  // ---- TRUE POSITIVES recorded, not fixed (FOLLOW-3 notes §G-1) --------------------------------------------------------------
  // (none left) PC-56 FOLLOW-11 R-3: settlement-cycle.repository.ts's getById and sellersInPeriod now read through replica.forTenant, so the
  // FOLLOW-4 T-1 entry (2) left this list — behind `settlement_cycles` (0144's row, OFF per tenant), the founder's rule (brief_follow11 §R-3).

  // ---- tests, migrations, scripts ------------------------------------------------------------------------------------------
  {
    files: ['**/__tests__/**', '**/*.spec.ts', '**/*.integration.spec.ts', '**/*.e2e-spec.ts', 'apps/*/test/**'],
    reason: 'Tests arrange and inspect state as the database owner / a named role on purpose (that is how RLS itself is proven); they are not request paths.',
    uncounted: 'Tests are not request paths and query raw on nearly every line of setup (4,815 hits in 215 spec files of api and worker at FOLLOW-5); new specs and fixture edits land every wave, so an exact count would only track churn, never a tenant bypass.',
    // PC-56 FOLLOW-7 H-2: a CEILING on the whole glob, checked by tools/scripts/check-tenant-guard-ceiling.js (CI), not by the rule.
    max: 5533,
    maxReason: 'The total with allowances off across every linted spec of apps/api and apps/worker src (217 files) at HEAD aa2a395a, measured by FOLLOW-7 (the FOLLOW-6 build notes record 5,082 in 215 files, from an earlier tree), was 5117. FOLLOW-8 raised it by 4, all kv_relay proof: tenant8e now ticks the broadcast schedule job on a kv_relay login (ALTER ROLE kv_relay LOGIN + the current_user check, as tenant8b does) and reads each backlog-rule row back (one SELECT helper); the N-5 gate pins kv_relay\'s UPDATE columns on tenant_broadcasts (one SELECT). FOLLOW-10b raised it by 26, all proof that the three dark jobs do nothing while OFF and exactly their act when ON, as kv_relay: the new follow10b-dark-jobs integration spec (22: the kv_relay login + current_user check, the fixture rows for six batches, five hires, two plans and a subscription, the flag switches for its own test database, and the read-backs of outbox events, statuses, ledger and the report row) and the N-5 gate (+4: kv_relay\'s exact 0267 columns on three tables, kv_relay\'s DELETE, kv_app\'s unchanged privileges, the three flags OFF). HARDEN-2 raised it by 69, all proof that the payout gate (0268) refuses each REVIEW-2 probe as the role that holds the power: the new harden2-payout-gate integration spec (+71: per-role SET ROLE probes of payouts, payout_batches, bank_accounts, data_subject_requests, user_tenant_roles, subscriptions and sms_spend_daily, the two exhaustive transition matrices, the grant table, the catalogue reads, the owner-arranged fixtures, and the end-to-end flow) and the L41 case in follow10b-dark-jobs (+5: the kv_relay claim read and the confirmed hires\' read-backs); the fixtures rewritten to arrange batches through the legal path (test/helpers/payout-batch.ts, test/helpers/sms-budget-day.ts) removed 8 elsewhere (harden1a −2, notify1b −3, notify1c −1, follow2b −1, payout-batch −1) and tenant7dm gained 1 (the rolled-back claim). FOLLOW-11 raised it by 29, all proof that the founder\'s three rules do nothing while their flags are OFF and exactly the rule when ON: the new follow11-founder-rules integration spec (+25: the kv_relay login + current_user check, the flag switches and their restore for its own test database, the fixture memberships, partitions, settlement lines and cycles, and the read-backs of statuses, outbox events, templates, statements, lines, the audit row and the ledger); the N-5 gate (+3: kv_relay\'s exact 0269 columns on user_memberships, its DELETE on user_memberships / notifications, the three flags OFF); and the memberships slice (+1: the past_due read-back of the lapse step). FOLLOW-13 raised it by 19 to 5264: the new follow13-loose-ends integration spec (+15: the kv_relay login + current_user check, the flag switches and their restore, the fixture settlement lines, and the read-backs of statements, open lines, audit rows, the ledger, kv_admin\'s payout_batches privileges and the servable templates) and the stricter HARDEN-1b / HARDEN-2 grant probes (+4: kv_admin\'s exact UPDATE columns read back, and the trigger-off fixture for a historic returned batch, now that no role may move a batch into returned). FOLLOW-14 raised it by 17 to 5281, all in the new follow14-dark-jobs-speak integration spec: the kv_relay login and the flag switches with their restore for its own test database, the fixture settlement lines (four per session TimeZone, at 18:29:59Z / 18:30Z / 18:29Z / 18:30Z), hires and batches, and the read-backs of statement links, outbox payloads, reminder markers and the 0271 privileges. FOLLOW-16 raised it by 66 to 5347: +41 is FOLLOW-15\'s follow15-owner-signs integration spec, which landed at HEAD cd149139 without raising this number (measured by FOLLOW-16: HEAD\'s tree totals 5322, so the check was already red at HEAD; the spec\'s queries are the owner-arranged run batches, payouts, members, the lender\'s partner membership, the flag switches and their restore, and the SET ROLE kv_app / kv_admin probes of the 0272 trigger and definer); +25 is the new follow16-same-clock integration spec: the owner-arranged run batches, payouts, members and the tenant\'s 45-minute cut-off setting, the flag switches and their restore, the read-backs of each batch\'s cut_off_at / execute_at and the submit\'s audit row, the rolled-back SET ROLE kv_app probes of 0273\'s clock (frozen, earlier, missing, half, passed, inverted), the rolled-back real claim and 0257\'s NOT_DUE refusal, and the 0273 column-privilege read. FOLLOW-17b raised it by 33 to 5380: +22 is the new follow17b-batch-expiry integration spec (the kv_relay login, the clock\'s own claim run as kv_relay in a rolled-back READ ONLY transaction and the flag switch with its restore for its own test database, the owner-arranged batches, bank account and payouts, and the read-backs of batch statuses, payouts, audit rows, outbox events, the next prepared batch and the servable templates); +11 is the HARDEN-2 release matrix (0274: the reject path\'s release SQL from a batch in each status, as kv_app and the owner, rolled back — the owner-arranged batches, the trigger-off fixture for a historic returned batch, the read-backs of each batch and payout, and the committed expired release). FOLLOW-18 raised it by 39 to 5419: +32 is the new follow18-stall-release integration spec (the kv_relay login, the clock\'s own claim run as kv_relay in a rolled-back READ ONLY transaction, the flag switch with its restore for its own test database, the owner-arranged batches, bank accounts and payouts (the executor\'s settled payout and the provider-reference / attempt marks), the rolled-back SET ROLE kv_app and owner probes of the 0275 release, and the read-backs of batch statuses and totals, payouts, audit rows, outbox events, the next prepared batch and the servable templates); +7 is HARDEN-2: the PAYOUT_ATTEMPTS_KEPT probes (0275: failed → queued without the count, as kv_relay, kv_app and the owner; the counter lowered) and the STALL RELEASE MATRIX (0275: the release from approved / executing batches at three ages with each send mark, as kv_app and the owner, rolled back — the owner-arranged marks, the executed batch and the read-backs). FOLLOW-19 raised it by 23 to 5442, all in the new follow19-payout-recon integration spec: the kv_relay login and its current_user check, the flag switch with its restore for its own test database, the owner-arranged seller role, bank account and processing payouts (the claim\'s move and the test clock on updated_at with the triggers off), the clock\'s own candidate read run as kv_relay in a rolled-back READ ONLY transaction, and the read-backs of payout rows, ledger postings, audit rows and outbox events that prove each row of the decision table and one wallet effect per race. FOLLOW-20 raised it by 15 to 5457: +16 is the new follow20-provider-reference integration spec (the owner-arranged payee role, bank account and claimed payouts, the test clock on updated_at with the triggers off, the catalogue reads that payouts.id is uuid and that no kv_ role may UPDATE it, the flag row, and the read-backs of payout rows, ledger postings, audit rows and outbox events that prove the webhook settles exactly once from the notes the create sent); -1 is follow19-payout-recon, whose provider reference is now computed (payouts.id) instead of read back from idempotency_key. FOLLOW-21 raised it by 21 to 5478, all in the new follow21-settlement-legs integration spec: the owner-arranged payee role and bank account, the claim\'s move to processing and the test clock on updated_at with the triggers off, the catalogue read that no kv_ role may UPDATE the producer-identifying payouts columns, and the read-backs of payout rows, ledger transactions and entries per account and currency, the payee\'s wallet balances and the owner-notice outbox events that prove every producer × outcome × path nets against its reservation. FOLLOW-22 raised it by 16 to 5494, all in the new follow22-owner-notice integration spec: the owner-arranged members (tenant_admins, farmers, another tenant\'s admin), their roles, the deny / live-grant / expired-grant overrides (the grants with the triggers off: a grant needs a checker proposal), the suspension and the inactive role, the bank account, the claim\'s move to processing and the test clock on updated_at with the triggers off, the member payout whose reservation link is cleared to make it unidentified, and the read-backs of payout statuses, the payee\'s balance, the owner-notice outbox events, the ops audit rows and the servable templates. PC-56 FOLLOW-23 raised it 5494 → 5513 (+19, all in the new follow23-owner-desk integration spec): its people fixtures — two tenants, nine users and their language, their roles (tenant_admin / banker / farmer), the deny of payout.approve, the deny of loan.manage, the live loan.manage grant (triggers off: a grant needs a checker proposal), the suspension, the opt-out preference rows written before the lock, the bank account, the co-op run row (triggers off), the claim\'s move to processing — and the read-backs of the outbox notices, the payee\'s balance, the notification rows, the catalogue row and the seeded role permissions. PC-56 FOLLOW-25 raised it 5513 → 5533 (+20, all in the new follow25-three-truths integration spec): the kv_relay login and its current_user check, the flag switch with its restore (and its cache keys) for its own test database, the owner-arranged bank accounts, payouts, the executor\'s settled payout and the attempt marks, and the read-backs of batch statuses / totals / executed_at, payouts, outbox events (items-released, batch-executed, expired) and audit rows, and the served template versions that prove a stall-released batch closes in the same tick exactly once and a notice is never written for nothing. A wave that adds raw test queries raises this number in review, and says why.',
  },
  {
    files: ['db/**', 'scripts/**', 'tools/**'],
    reason: 'Migrations, seeds and operator scripts run as the owner by definition (and are not linted by the app packages).',
    uncounted: 'No lint run reaches these paths (the rules are wired for apps/api, apps/worker and apps/admin-api src only), so there is nothing to measure a count against.',
  },
];
