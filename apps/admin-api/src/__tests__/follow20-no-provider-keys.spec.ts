// src/__tests__/follow20-no-provider-keys.spec.ts · PC-56 FOLLOW-20 P-4 (F19-9) — admin-api's tests never see a payment-provider key:
// test/no-provider-keys.js is a setupFiles entry of both projects, so no RazorpayX / Razorpay name is visible here whatever the shell exported.
import { createRequire } from 'node:module';
import { resolve } from 'node:path';

const NAMES = ['RAZORPAYX_KEY_ID', 'RAZORPAYX_KEY_SECRET', 'RAZORPAYX_ACCOUNT_NUMBER', 'RAZORPAYX_WEBHOOK_SECRET', 'RAZORPAY_KEY_ID', 'RAZORPAY_KEY_SECRET', 'RAZORPAY_WEBHOOK_SECRET', 'RAZORPAY_BUSINESS_ID'];
const VISIBLE_AT_LOAD = NAMES.filter((n) => process.env[n] !== undefined);

describe('PC-56 FOLLOW-20 · admin-api never sees provider keys', () => {
  it('no provider name is visible, and the setup file is in both projects', () => {
    expect(VISIBLE_AT_LOAD).toEqual([]);
    const cfg = createRequire(__filename)(resolve(__dirname, '../../jest.config.js')) as { projects: Array<{ displayName: string; setupFiles?: string[] }> };
    expect(cfg.projects.map((p) => [p.displayName, p.setupFiles])).toEqual([['unit', ['<rootDir>/../test/no-provider-keys.js']], ['integration', ['<rootDir>/../test/no-provider-keys.js']]]);
  });
});
