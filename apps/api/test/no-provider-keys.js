// apps/api/test/no-provider-keys.js · PC-56 FOLLOW-19 — THE TEST HARNESS NEVER SEES REAL PAYMENT-PROVIDER KEYS.
//
// A `setupFiles` entry of EVERY apps/api jest project (unit, unit-utc, integration, e2e): it runs in each test worker BEFORE any module
// is loaded. A shell that sources the repo's .env exports the RazorpayX / Razorpay names, and `payoutGatewayProvider`
// (payments.module.ts) would then wire the REAL RazorpayX gateway into a test — a network call, a payout created at the provider. These
// names are deleted here, so every suite runs on the sandbox gateways and makes no provider call. A spec that needs a gateway configured
// builds it itself with a fake value (src/__tests__/follow19-no-provider-keys.spec.ts proves this file is in force).
'use strict';
for (const name of [
  'RAZORPAYX_KEY_ID', 'RAZORPAYX_KEY_SECRET', 'RAZORPAYX_ACCOUNT_NUMBER', 'RAZORPAYX_WEBHOOK_SECRET',
  'RAZORPAY_KEY_ID', 'RAZORPAY_KEY_SECRET', 'RAZORPAY_WEBHOOK_SECRET', 'RAZORPAY_BUSINESS_ID',
]) delete process.env[name];
