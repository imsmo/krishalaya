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
      'apps/api/src/core/tenancy-context/storefront-public-stats.job.ts',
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
      'apps/api/src/modules/ai-governance/jobs/moderation-notice-delivery.cadence-job.ts': 11,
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
      'apps/api/src/modules/payments/jobs/payout-execution.job.ts': 4,
      'apps/api/src/modules/payments/jobs/settlement-statements.job.ts': 4,
      'apps/api/src/modules/promotions/jobs/festival-campaign-scheduler.job.ts': 4,
      'apps/api/src/modules/promotions/jobs/promo-budget-watch.job.ts': 4,
      'apps/api/src/modules/reviews/jobs/review-prompts.job.ts': 6,
      'apps/api/src/modules/schemes/jobs/eligibility-sweep.job.ts': 1,
      'apps/api/src/modules/support/jobs/platform-reply-delivery.cadence-job.ts': 11,
      'apps/api/src/modules/support/jobs/sla-breach-escalation.job.ts': 1,
      'apps/api/src/modules/tenancy/jobs/renewal-invoices.job.ts': 4,
      'apps/api/src/modules/tenancy/jobs/saas-billing-cycle.job.ts': 9,
      'apps/api/src/modules/tenancy/jobs/trial-expiry.job.ts': 5,
      'apps/api/src/modules/tenancy/jobs/usage-limit-alerts.job.ts': 9,
      'apps/api/src/modules/tenant-api-keys/jobs/api-key-proposals-expiry.job.ts': 1,
      'apps/api/src/modules/tenant-integrations/jobs/integration-proposals-clock.job.ts': 1,
      'apps/api/src/modules/tenant-integrations/jobs/integration-reverify.job.ts': 1,
      'apps/api/src/core/media/image-processing.job.ts': 4,
      'apps/api/src/core/tenancy-context/storefront-public-stats.job.ts': 1,
    },
    reason: 'kv_relay jobs: the outbox relay and the ScheduledJobsRunner hand every job a kv_relay pool (BYPASSRLS, its own grants — core/jobs/scheduled-job.ts). Cross-tenant scans are their nature; per-tenant writes set app.tenant_id on the claimed connection. payout-batch.service.runDue and export-job.repository\'s claim methods are the job-side halves, called only with the runner\'s pool.',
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
    ],
    counts: {
      'apps/api/src/modules/auctions/repositories/auction.repository.ts': 1,
      'apps/api/src/modules/communication/repositories/broadcast.repository.ts': 1,
      'apps/api/src/modules/education/repositories/live-session.repository.ts': 1,
      'apps/api/src/modules/education/services/live-session.service.ts': 7,
      'apps/api/src/modules/labour/repositories/labour-booking.repository.ts': 1,
      'apps/api/src/modules/logistics/services/pod-review.service.ts': 1,
      'apps/api/src/modules/offers/repositories/listing-offer.repository.ts': 1,
      'apps/api/src/modules/orders/repositories/order.repository.ts': 1,
      'apps/api/src/modules/requirements/repositories/requirement.repository.ts': 1,
      'apps/api/src/modules/tenancy/repositories/setting-governance.repository.ts': 1,
      'apps/api/src/modules/tenancy/repositories/tenant-branding.repository.ts': 1,
      'apps/api/src/modules/tenancy/repositories/tenant-domain.repository.ts': 1,
    },
    reason: 'kv_relay tenant enumerators: one method each that takes the job runner\'s `pool: Pool` parameter and lists WHICH tenants to visit (tenants / a due-row scan); the per-tenant work then runs through uow.run. live-session.service.remindTick claims a reminder row on that pool. The flagged receiver is that parameter and nothing else in the file.',
  },
  {
    // FOLLOW-5 L-1: was the whole app (apps/worker/src/**); these are the two worker files that query raw. Worker specs fall to the
    // tests entry below.
    files: ['apps/worker/src/db.ts', 'apps/worker/src/jobs/webhook-delivery.job.ts'],
    counts: { 'apps/worker/src/db.ts': 1, 'apps/worker/src/jobs/webhook-delivery.job.ts': 10 },
    reason: 'apps/worker connects only as kv_relay (WorkerConfig refuses any other role in production): every job there is a kv_relay job.',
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
      'apps/api/src/modules/gov-console/repositories/gov-console.repository.ts': 24,
      'apps/api/src/modules/partner-console/repositories/partner-console.repository.ts': 8,
      'apps/api/src/modules/partner-api/repositories/partner-api.repository.ts': 8,
    },
    reason: 'Separate realms (government authority, lending partner): their reads go through SECURITY DEFINER functions scoped by the realm membership / consent, opened via gov-realm-uow / partner-realm-uow or their own definer calls — not by a tenant id.',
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
    ],
    counts: {
      'apps/api/src/core/tenancy-context/tenant-slug-resolver.ts': 6,
      'apps/api/src/core/tenancy-context/storefront-public.read-model.ts': 9,
      'apps/api/src/modules/tenant-api-keys/repositories/api-key.repository.ts': 2,
      'apps/api/src/modules/logistics/services/slot-proposal.service.ts': 2,
      'apps/api/src/modules/logistics/services/cold-chain-ingest.service.ts': 10,
      'apps/api/src/core/webhooks/inbound-webhook.sink.pg.ts': 2,
    },
    reason: 'Pre-tenant resolution: the tenant is what these calls DISCOVER (slug/host → tenant, public storefront profile, API-key prefix, a public slot-proposal link, a device key, an inbound provider webhook). Each reads through a SECURITY DEFINER function or a tenant-less table; cold-chain-ingest then sets app.tenant_id from the resolved key before writing.',
  },

  // ---- named platform repositories: tables with no tenant -------------------------------------------------------------------
  {
    files: [
      'apps/api/src/core/health/health.controller.ts',
      'apps/api/src/core/resilience/circuit-event.recorder.ts',
      'apps/api/src/modules/market-intel/read-models/market-settings.read-model.ts',
      'apps/api/src/modules/tenancy/read-models/billing-tax-rate.ts',
    ],
    counts: {
      'apps/api/src/core/health/health.controller.ts': 1,
      'apps/api/src/core/resilience/circuit-event.recorder.ts': 2,
      'apps/api/src/modules/market-intel/read-models/market-settings.read-model.ts': 1,
      'apps/api/src/modules/tenancy/read-models/billing-tax-rate.ts': 1,
    },
    reason: 'Platform tables with no tenant: `SELECT 1`, circuit_events, platform_setting_values. There is no tenant to scope by.',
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
  {
    files: ['apps/api/src/modules/payments/repositories/settlement-cycle.repository.ts'],
    counts: { 'apps/api/src/modules/payments/repositories/settlement-cycle.repository.ts': 2 },
    reason: 'TRUE POSITIVE, STOPPED BY RULE (FOLLOW-4 T-1, survey_follow4.md §1): getById and sellersInPeriod still read FORCE-RLS settlement_cycles / settlement_lines on this.pools.replica(0) with NO app.tenant_id, so kv_app sees 0 rows. Today that makes POST /settlements/:id/generate answer 404 and no cycle ever issues statements. Fixing them would START ISSUING SETTLEMENT STATEMENTS (settlement_lines linked, cycles closed) where none are issued today, so they wait for the founder (Law 9). The other six reads of this file moved to replica.forTenant in FOLLOW-4; plan-usage.repository left this list entirely.',
    follow: 'FOLLOW-4 T-1',
  },

  // ---- tests, migrations, scripts ------------------------------------------------------------------------------------------
  {
    files: ['**/__tests__/**', '**/*.spec.ts', '**/*.integration.spec.ts', '**/*.e2e-spec.ts', 'apps/*/test/**'],
    reason: 'Tests arrange and inspect state as the database owner / a named role on purpose (that is how RLS itself is proven); they are not request paths.',
    uncounted: 'Tests are not request paths and query raw on nearly every line of setup (4,815 hits in 215 spec files of api and worker at FOLLOW-5); new specs and fixture edits land every wave, so an exact count would only track churn, never a tenant bypass.',
  },
  {
    files: ['db/**', 'scripts/**', 'tools/**'],
    reason: 'Migrations, seeds and operator scripts run as the owner by definition (and are not linted by the app packages).',
    uncounted: 'No lint run reaches these paths (the rules are wired for apps/api, apps/worker and apps/admin-api src only), so there is nothing to measure a count against.',
  },
];
