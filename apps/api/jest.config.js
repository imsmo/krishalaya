// apps/api/jest.config.js
// Phase-1 scope: the fully-implemented `listings` vertical slice (+ shared core).
// `unit` runs everywhere (pure/mocked, no infra). `integration` needs a real
// Postgres (DATABASE_URL) and runs in the CI service-container job. As each
// further PRD module is implemented, add its path to the testMatch globs.
//
// PC-56 CI-4: pin the timezone. Specs that prove date columns are not "a day early in +05:30" (e.g.
// partner-loans.rules.spec.ts) assume Asia/Kolkata, which was only true on a developer machine set to IST; GitHub
// runners are UTC. Set here, before jest spawns its workers, so every worker inherits it.
process.env.TZ = 'Asia/Kolkata';
// PC-56 FOLLOW-3 G-4: the zone this config promises, for src/__tests__/follow3-utc-project.spec.ts (jest.utc.config.js overrides both).
process.env.KV_EXPECT_TZ = 'Asia/Kolkata';

module.exports = {
  projects: [
    {
      displayName: 'unit',
      setupFiles: ['<rootDir>/../test/no-provider-keys.js'],   // PC-56 FOLLOW-19: no real payment-provider key ever reaches a test
      preset: 'ts-jest',
      testEnvironment: 'node',
      rootDir: 'src',
      testMatch: [
        '<rootDir>/modules/listings/__tests__/**/*.spec.ts',
        '<rootDir>/modules/identity/__tests__/**/*.spec.ts',
        // PC-56 TENANT-9c · the auditor realm (its audit-cursor spec had been written and never run: the module was not listed).
        '<rootDir>/modules/audit/__tests__/**/*.spec.ts',
        // PC-56 TENANT-9d · ESG.
        '<rootDir>/modules/esg/__tests__/**/*.spec.ts',
        // PC-56 TENANT-12 · the digital twin (honest frame, no model).
        '<rootDir>/modules/twin/__tests__/**/*.spec.ts',
        // PC-56 TENANT-13a · webhooks & the delivery rail (its unit spec had been written and never run: the module was not listed).
        '<rootDir>/modules/tenant-webhooks/__tests__/**/*.spec.ts',
        // PC-56 TENANT-13c · tenant API keys & integrations (the integrations unit spec had been written and never run: not listed).
        '<rootDir>/modules/tenant-api-keys/__tests__/**/*.spec.ts',
        '<rootDir>/modules/tenant-integrations/__tests__/**/*.spec.ts',
        '<rootDir>/modules/catalogue/__tests__/**/*.spec.ts',
        '<rootDir>/modules/orders/__tests__/**/*.spec.ts',
        '<rootDir>/modules/payments/__tests__/**/*.spec.ts',
        '<rootDir>/modules/auctions/__tests__/**/*.spec.ts',
        '<rootDir>/modules/offers/__tests__/**/*.spec.ts',
        '<rootDir>/modules/requirements/__tests__/**/*.spec.ts',
        '<rootDir>/modules/logistics/__tests__/**/*.spec.ts',
        '<rootDir>/modules/reviews/__tests__/**/*.spec.ts',
        '<rootDir>/modules/disputes/__tests__/**/*.spec.ts',
        '<rootDir>/modules/promotions/__tests__/**/*.spec.ts',
        '<rootDir>/modules/memberships/__tests__/**/*.spec.ts',
        '<rootDir>/modules/tenancy/__tests__/**/*.spec.ts',
        // PC-56 STORE-1c · lookups (its unit spec had been written and never run: the module was not listed — found when W307's registry
        // read 500'd for an anonymous caller).
        '<rootDir>/modules/lookups/__tests__/**/*.spec.ts',
        '<rootDir>/modules/labour/__tests__/**/*.spec.ts',
        // PC-56 TENANT-11c · group lots (its domain spec had been written and never run: the module was not listed).
        '<rootDir>/modules/group-lots/__tests__/**/*.spec.ts',
        '<rootDir>/modules/livestock/__tests__/**/*.spec.ts',
        '<rootDir>/modules/dairy/__tests__/**/*.spec.ts',
        '<rootDir>/modules/equipment/__tests__/**/*.spec.ts',
        '<rootDir>/modules/warehousing/__tests__/**/*.spec.ts',
        '<rootDir>/modules/contract-farming/__tests__/**/*.spec.ts',
        '<rootDir>/modules/exports/__tests__/**/*.spec.ts',
        '<rootDir>/modules/land-soil-weather/__tests__/**/*.spec.ts',
        '<rootDir>/modules/fintech/__tests__/**/*.spec.ts',
        '<rootDir>/modules/partner-api/__tests__/**/*.spec.ts',
        // PC-56 PARTNER-0 · the partner console realm (identity + RBAC + the consent-gated read).
        '<rootDir>/modules/partner-console/__tests__/**/*.spec.ts',
        // PC-56 GOV-0 · the government console realm (memberships, sign-in, the recorded read).
        '<rootDir>/modules/gov-console/__tests__/**/*.spec.ts',
        '<rootDir>/modules/insurance/__tests__/**/*.spec.ts',
        '<rootDir>/modules/schemes/__tests__/**/*.spec.ts',
        '<rootDir>/modules/services-marketplace/__tests__/**/*.spec.ts',
        '<rootDir>/modules/communication/__tests__/**/*.spec.ts',
        '<rootDir>/modules/education/__tests__/**/*.spec.ts',
        '<rootDir>/modules/ambassadors/__tests__/**/*.spec.ts',
        '<rootDir>/modules/support/__tests__/**/*.spec.ts',
        '<rootDir>/modules/cms/__tests__/**/*.spec.ts',
        '<rootDir>/modules/market-intel/__tests__/**/*.spec.ts',
        // PC-56 TENANT-SW-f · the tenant insights (mandi pulse, demand map, wastage, report builder).
        '<rootDir>/modules/insights/__tests__/**/*.spec.ts',
        '<rootDir>/modules/traceability/__tests__/**/*.spec.ts',
        '<rootDir>/modules/ai-governance/__tests__/**/*.spec.ts',
        '<rootDir>/core/**/__tests__/**/*.spec.ts',
        // HOTFIX-1 · the full-AppModule boot gate (no DB needed: DI resolution only).
        '<rootDir>/__tests__/**/*.spec.ts',
        '<rootDir>/shared/**/__tests__/**/*.spec.ts',
      ],
      testPathIgnorePatterns: ['\\.e2e-spec\\.ts$', '\\.integration\\.spec\\.ts$'],
    },
    {
      displayName: 'integration',
      setupFiles: ['<rootDir>/../test/no-provider-keys.js'],   // PC-56 FOLLOW-19: no real payment-provider key ever reaches a test
      preset: 'ts-jest',
      testEnvironment: 'node',
      rootDir: 'src',
      // Build the test DB ONCE from the real db/migrations + seeds (single source of truth).
      globalSetup: '<rootDir>/../test/integration-global-setup.js',
      // PC-56 TEST-1: a real-Postgres + full-AppModule test does several round trips per step; jest's 5 s unit default failed
      // them at random on a loaded machine (a CI runner, or a laptop running other suites). A test that is genuinely stuck
      // still fails — at 30 s. (A setup file, not `testTimeout`: jest 29 ignores that key inside a project.)
      setupFilesAfterEnv: ['<rootDir>/../test/integration-timeout.js'],
      testMatch: ['<rootDir>/modules/listings/__tests__/**/*.integration.spec.ts', '<rootDir>/modules/identity/__tests__/**/*.integration.spec.ts', '<rootDir>/modules/audit/__tests__/**/*.integration.spec.ts', '<rootDir>/modules/esg/__tests__/**/*.integration.spec.ts', '<rootDir>/modules/twin/__tests__/**/*.integration.spec.ts', '<rootDir>/modules/tenant-webhooks/__tests__/**/*.integration.spec.ts', '<rootDir>/modules/tenant-api-keys/__tests__/**/*.integration.spec.ts', '<rootDir>/modules/tenant-integrations/__tests__/**/*.integration.spec.ts', '<rootDir>/modules/catalogue/__tests__/**/*.integration.spec.ts', '<rootDir>/modules/orders/__tests__/**/*.integration.spec.ts', '<rootDir>/modules/payments/__tests__/**/*.integration.spec.ts', '<rootDir>/modules/auctions/__tests__/**/*.integration.spec.ts', '<rootDir>/modules/offers/__tests__/**/*.integration.spec.ts', '<rootDir>/modules/requirements/__tests__/**/*.integration.spec.ts', '<rootDir>/modules/logistics/__tests__/**/*.integration.spec.ts', '<rootDir>/modules/reviews/__tests__/**/*.integration.spec.ts', '<rootDir>/modules/disputes/__tests__/**/*.integration.spec.ts', '<rootDir>/modules/promotions/__tests__/**/*.integration.spec.ts', '<rootDir>/modules/memberships/__tests__/**/*.integration.spec.ts', '<rootDir>/modules/tenancy/__tests__/**/*.integration.spec.ts', '<rootDir>/modules/labour/__tests__/**/*.integration.spec.ts', '<rootDir>/modules/group-lots/__tests__/**/*.integration.spec.ts', '<rootDir>/modules/livestock/__tests__/**/*.integration.spec.ts', '<rootDir>/modules/dairy/__tests__/**/*.integration.spec.ts', '<rootDir>/modules/equipment/__tests__/**/*.integration.spec.ts', '<rootDir>/modules/warehousing/__tests__/**/*.integration.spec.ts', '<rootDir>/modules/contract-farming/__tests__/**/*.integration.spec.ts', '<rootDir>/modules/exports/__tests__/**/*.integration.spec.ts', '<rootDir>/modules/land-soil-weather/__tests__/**/*.integration.spec.ts', '<rootDir>/modules/fintech/__tests__/**/*.integration.spec.ts', '<rootDir>/modules/partner-api/__tests__/**/*.integration.spec.ts', '<rootDir>/modules/partner-console/__tests__/**/*.integration.spec.ts', '<rootDir>/modules/insurance/__tests__/**/*.integration.spec.ts', '<rootDir>/modules/schemes/__tests__/**/*.integration.spec.ts', '<rootDir>/modules/services-marketplace/__tests__/**/*.integration.spec.ts', '<rootDir>/modules/communication/__tests__/**/*.integration.spec.ts', '<rootDir>/modules/education/__tests__/**/*.integration.spec.ts', '<rootDir>/modules/ambassadors/__tests__/**/*.integration.spec.ts', '<rootDir>/modules/support/__tests__/**/*.integration.spec.ts', '<rootDir>/modules/cms/__tests__/**/*.integration.spec.ts', '<rootDir>/modules/market-intel/__tests__/**/*.integration.spec.ts', '<rootDir>/modules/insights/__tests__/**/*.integration.spec.ts', '<rootDir>/modules/traceability/__tests__/**/*.integration.spec.ts', '<rootDir>/modules/ai-governance/__tests__/**/*.integration.spec.ts', '<rootDir>/core/**/__tests__/**/*.integration.spec.ts',
        // PC-56 HOTFIX-2 · the relay-as-kv_relay gate (boots the real AppModule; every registered outbox handler, dispatched as kv_relay).
        '<rootDir>/__tests__/**/*.integration.spec.ts'],
    },
    {
      // HTTP-through-the-app e2e: boots the REAL AppModule over the same test DB the integration
      // globalSetup builds (real migrations + seeds), driven by supertest. Each spec describe.skips
      // itself when DATABASE_URL is unset, so it runs in the CI DB job and is a no-op elsewhere.
      displayName: 'e2e',
      setupFiles: ['<rootDir>/../test/no-provider-keys.js'],   // PC-56 FOLLOW-19: no real payment-provider key ever reaches a test
      preset: 'ts-jest',
      testEnvironment: 'node',
      rootDir: 'src',
      globalSetup: '<rootDir>/../test/integration-global-setup.js',
      testMatch: ['<rootDir>/modules/**/__tests__/**/*.e2e-spec.ts', '<rootDir>/../test/e2e/**/*.e2e-spec.ts'],
    },
  ],
};
