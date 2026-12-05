// packages/config/eslint/rules/no-float-money.allow.js · PC-56 FOLLOW-3 G-1 — THE no-float-money ALLOW-LIST.
//
// Each entry is a file where a minor-unit amount becomes a JS number ON PURPOSE, and says why. Every value converted here is an
// integer number of paise far below 2^53 (₹90 lakh crore), so the double is exact — but nothing CHECKS that today, which is what the
// `follow` item owns (one checked `minorToJsonNumber()` that refuses a non-safe-integer instead of rounding it).
'use strict';

module.exports = [
  {
    files: [
      'apps/api/src/modules/payments/gateway/razorpay.gateway.ts',
      'apps/api/src/modules/payments/gateway/razorpayx.gateway.ts',
      'apps/api/src/modules/payments/services/payment.service.ts',
    ],
    reason: 'Provider contract: Razorpay / RazorpayX take `amount` as a JSON INTEGER of paise, so the bigint is serialised as a number at the HTTP edge (payment.service: the dev-sandbox order mirrors that body). No arithmetic is done on the number.',
    follow: 'FOLLOW-4 M-1 (a checked minorToJsonNumber at the edge)',
  },
  {
    files: ['apps/api/src/core/search/indices/listings.index.ts'],
    reason: 'OpenSearch `price_sort` is a numeric sort key (the display price stays the string price_minor in the same document). Exact for any real paise value.',
    follow: 'FOLLOW-4 M-1',
  },
  {
    files: ['apps/api/src/modules/education/domain/royalty-split.ts'],
    reason: 'Refusal path only: a gross that is not a positive bigint is REFUSED, and Number() only prints the bad value into the 422 message. No amount is computed from it.',
  },
  {
    files: [
      'apps/api/src/__tests__/store3a-orders.integration.spec.ts',
      'apps/api/src/__tests__/store4c-notifications-prefs.integration.spec.ts',
      'apps/api/src/modules/payments/__tests__/order-reference-guard.spec.ts',
      'apps/api/src/modules/payments/__tests__/store3c-capture-due.spec.ts',
    ],
    reason: 'Specs that forge a Razorpay webhook body, which carries `amount` as a JSON number of paise — the provider\'s shape, reproduced exactly.',
  },
  {
    files: ['apps/api/src/modules/partner-api/__tests__/partner-webhook-projection.spec.ts'],
    reason: 'Feeds a FLOAT money value (approvedMinor: 2850000.5) on purpose, to prove the partner projection drops it.',
  },
];
