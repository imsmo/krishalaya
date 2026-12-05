// packages/config/eslint/rules/no-float-money.allow.js · PC-56 FOLLOW-3 G-1 — THE no-float-money ALLOW-LIST.
//
// Each entry is a file where a minor-unit amount becomes a JS number ON PURPOSE, and says why.
// PC-56 FOLLOW-5 L-1: each named file carries in `counts` the exact number of hits the rule finds there with allowances off; one
// more (`overAllowance`) or one fewer (`staleAllowance`) is an error, so a new Number(x_minor) in an allowed file is seen.
//
// PC-56 FOLLOW-4 M-1: the provider edges (razorpay.gateway, razorpayx.gateway, payment.service's sandbox body, listings.index's
// price_sort) are NO LONGER here. They convert through the one checked helper, `minorToProviderNumber()` in
// apps/api/src/shared/utils/money.ts, which refuses (MINOR_UNITS_UNSAFE) a fractional, negative, non-numeric or > 2^53−1 amount
// instead of rounding it — so the rule covers those files again, and any new unchecked Number(x_minor) in them is an error.
'use strict';

module.exports = [
  {
    files: ['apps/api/src/modules/education/domain/royalty-split.ts'],
    counts: { 'apps/api/src/modules/education/domain/royalty-split.ts': 1 },
    reason: 'Refusal path only: a gross that is not a positive bigint is REFUSED, and Number() only prints the bad value into the 422 message. No amount is computed from it.',
  },
  {
    files: [
      'apps/api/src/__tests__/store3a-orders.integration.spec.ts',
      'apps/api/src/__tests__/store4c-notifications-prefs.integration.spec.ts',
      'apps/api/src/modules/payments/__tests__/order-reference-guard.spec.ts',
      'apps/api/src/modules/payments/__tests__/store3c-capture-due.spec.ts',
    ],
    counts: {
      'apps/api/src/__tests__/store3a-orders.integration.spec.ts': 2,
      'apps/api/src/__tests__/store4c-notifications-prefs.integration.spec.ts': 1,
      'apps/api/src/modules/payments/__tests__/order-reference-guard.spec.ts': 1,
      'apps/api/src/modules/payments/__tests__/store3c-capture-due.spec.ts': 1,
    },
    reason: 'Specs that forge a Razorpay webhook body, which carries `amount` as a JSON number of paise — the provider\'s shape, reproduced exactly.',
  },
  {
    files: ['apps/api/src/modules/partner-api/__tests__/partner-webhook-projection.spec.ts'],
    counts: { 'apps/api/src/modules/partner-api/__tests__/partner-webhook-projection.spec.ts': 1 },
    reason: 'Feeds a FLOAT money value (approvedMinor: 2850000.5) on purpose, to prove the partner projection drops it.',
  },
  // ---- PC-56 LINT-2: the clients (web apps, mobile, sdk-js) -------------------------------------------------------------------
  {
    files: ['apps/web-partner/src/test/lender-figures.spec.ts'],
    counts: { 'apps/web-partner/src/test/lender-figures.spec.ts': 4 },
    reason: 'A spec that pushes a minor-unit string past 2^53 through Number() ON PURPOSE, to prove a float loses the last paisa and the page must not use one.',
  },
  {
    files: ['apps/mobile/src/core/payments/checkout.ts'],
    counts: { 'apps/mobile/src/core/payments/checkout.ts': 1 },
    reason: 'Provider edge: react-native-razorpay requires `amount` as an integer paise number. The server mints the order (order_id) and refuses a bad amount through minorToProviderNumber(); the one Number() is inside providerAmount(), which first refuses (MINOR_UNITS_UNSAFE) anything but a positive whole paise string <= 2^53 - 1, so it is exact or never sent (PC-56 FOLLOW-10a, closing LINT-2 M-1 in the refusing direction).',
  },
];
