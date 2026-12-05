// packages/config/eslint/index.js · the Krishalaya ESLint plugin (PC-56 FOLLOW-3 G-1): the two law rules and their allow-lists.
// Wired by the root eslint.config.mjs as `krishalaya/tenant-guard` and `krishalaya/no-float-money` (errors) for apps/api, apps/worker
// and apps/admin-api. Each rule has a RuleTester spec in ./__tests__ (node --test).
'use strict';

module.exports = {
  meta: { name: '@krishalaya/eslint-plugin', version: '0.1.0' },
  rules: {
    'tenant-guard': require('./rules/tenant-guard'),
    'no-float-money': require('./rules/no-float-money'),
  },
  allow: {
    'tenant-guard': require('./rules/tenant-guard.allow'),
    'no-float-money': require('./rules/no-float-money.allow'),
  },
};
