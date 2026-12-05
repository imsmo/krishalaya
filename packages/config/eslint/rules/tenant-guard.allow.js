// packages/config/eslint/rules/tenant-guard.allow.js · PC-56 FOLLOW-3 G-1 — THE tenant-guard ALLOW-LIST.
//
// Every entry names the narrowest set of files that may run a raw pg `.query(` (one not obtained through uow.run / replica.forTenant),
// and says WHY. The rule refuses an entry with no reason. Adding a file here is a reviewed decision, not a way to silence the rule:
// a file that is not listed and queries raw is a Law 1 error.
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
    reason: 'Core request plumbing that runs before/around the unit of work (guards, flags, quota, RBAC cache, audit, idempotency claim) or a read that must not join the caller\'s tx: each opens its own BEGIN … set_config(\'app.tenant_id\', $1, true) … COMMIT — the same shape as read-replica.pg — or touches only tenant-less tables (idempotency_keys, platform feature_flags).',
  },

  // ---- the outbox relay and the in-process job runner (kv_relay, BYPASSRLS by design) ----------------------------------------
  {
    files: [
      'apps/api/src/core/outbox/outbox.dispatcher.ts',
      'apps/api/src/core/jobs/jobs.runner.ts',
      'apps/api/src/**/jobs/**',
      'apps/api/src/**/*.job.ts',
      'apps/api/src/**/*.cadence-job.ts',
      'apps/api/src/**/*.cadence-jobs.ts',
      'apps/api/src/core/exports-plane/export-job.repository.ts',
      'apps/api/src/modules/payments/services/payout-batch.service.ts',
    ],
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
    reason: 'kv_relay tenant enumerators: one method each that takes the job runner\'s `pool: Pool` parameter and lists WHICH tenants to visit (tenants / a due-row scan); the per-tenant work then runs through uow.run. live-session.service.remindTick claims a reminder row on that pool. The flagged receiver is that parameter and nothing else in the file.',
  },
  { files: ['apps/worker/src/**'], reason: 'apps/worker connects only as kv_relay (WorkerConfig refuses any other role in production): every job there is a kv_relay job.' },

  // ---- the realms that are not tenants ---------------------------------------------------------------------------------------
  { files: ['apps/admin-api/src/**'], reason: 'Law 11: admin-api is the god-mode realm (kv_admin, its own auth). It is platform-wide by definition and has no tenancy context to go through.' },
  {
    files: [
      'apps/api/src/modules/gov-console/repositories/gov-console.repository.ts',
      'apps/api/src/modules/partner-console/repositories/partner-console.repository.ts',
      'apps/api/src/modules/partner-api/repositories/partner-api.repository.ts',
    ],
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
    reason: 'Platform tables with no tenant: `SELECT 1`, circuit_events, platform_setting_values. There is no tenant to scope by.',
  },
  {
    files: [
      'apps/api/src/modules/payments/read-models/org-wallet.read-model.ts',
      'apps/api/src/modules/payments/read-models/wallet-balance.read-model.ts',
      'apps/api/src/modules/payments/read-models/wallet-insights.read-model.ts',
      'apps/api/src/modules/payments/read-models/wallet-ledger.read-model.ts',
    ],
    reason: 'The wallet book (wallet_accounts / ledger_transactions / ledger_entries) carries NO row-level policy by design (0014, 0077: the ledger is the wallet service\'s, kv_app holds SELECT only). Isolation is in each query\'s predicate (owner_user_id = caller, or accounts resolved from the context\'s tenantId), as each file\'s header documents.',
  },

  // ---- TRUE POSITIVES recorded, not fixed (FOLLOW-3 notes §G-1) --------------------------------------------------------------
  {
    files: ['apps/api/src/modules/payments/repositories/settlement-cycle.repository.ts'],
    reason: 'TRUE POSITIVE, STOPPED BY RULE (FOLLOW-4 T-1, survey_follow4.md §1): getById and sellersInPeriod still read FORCE-RLS settlement_cycles / settlement_lines on this.pools.replica(0) with NO app.tenant_id, so kv_app sees 0 rows. Today that makes POST /settlements/:id/generate answer 404 and no cycle ever issues statements. Fixing them would START ISSUING SETTLEMENT STATEMENTS (settlement_lines linked, cycles closed) where none are issued today, so they wait for the founder (Law 9). The other six reads of this file moved to replica.forTenant in FOLLOW-4; plan-usage.repository left this list entirely.',
    follow: 'FOLLOW-4 T-1',
  },

  // ---- tests, migrations, scripts ------------------------------------------------------------------------------------------
  {
    files: ['**/__tests__/**', '**/*.spec.ts', '**/*.integration.spec.ts', '**/*.e2e-spec.ts', 'apps/*/test/**'],
    reason: 'Tests arrange and inspect state as the database owner / a named role on purpose (that is how RLS itself is proven); they are not request paths.',
  },
  { files: ['db/**', 'scripts/**', 'tools/**'], reason: 'Migrations, seeds and operator scripts run as the owner by definition (and are not linted by the app packages).' },
];
