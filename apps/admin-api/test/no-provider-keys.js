// apps/admin-api/test/no-provider-keys.js · PC-56 FOLLOW-20 P-4 (F19-9) — THE ADMIN-API TEST HARNESS NEVER SEES REAL PAYMENT-PROVIDER KEYS.
//
// A `setupFiles` entry of BOTH apps/admin-api jest projects (unit, integration): it runs in each test worker BEFORE any module is loaded.
// A shell that sources the repo's .env exports the RazorpayX / Razorpay names. admin-api builds no payout gateway today, but nothing in a
// test should ever be able to read a provider key, so these names are deleted here exactly as apps/api/test/no-provider-keys.js and
// apps/worker/test/no-provider-keys.js delete them (src/__tests__/follow20-no-provider-keys.spec.ts proves this file is in force).
'use strict';
for (const name of [
  'RAZORPAYX_KEY_ID', 'RAZORPAYX_KEY_SECRET', 'RAZORPAYX_ACCOUNT_NUMBER', 'RAZORPAYX_WEBHOOK_SECRET',
  'RAZORPAY_KEY_ID', 'RAZORPAY_KEY_SECRET', 'RAZORPAY_WEBHOOK_SECRET', 'RAZORPAY_BUSINESS_ID',
]) delete process.env[name];
