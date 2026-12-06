// src/__tests__/follow19-no-provider-keys.spec.ts · PC-56 FOLLOW-19 — THE TEST HARNESS NEVER SEES REAL PAYMENT-PROVIDER KEYS.
//
// A shell that sources the repo's .env exports RAZORPAYX_KEY_ID; `payoutGatewayProvider` then wires the REAL RazorpayX gateway, and a test
// that executes a payout would call the provider. `test/no-provider-keys.js` (a `setupFiles` entry of every apps/api jest project, run before
// any module loads) deletes those names. This spec proves:
//   (1) no provider name is visible to a test — run it with RAZORPAYX_KEY_ID=rzp_test_fake exported in the shell and it must stay green;
//   (2) the setup file is listed in every project (unit, unit-utc, integration, e2e) and the worker's config;
//   (3) the hazard is real: a config that DOES carry the key wires RazorpayXGateway (constructed only: no call is made);
//   (4) with the key exported and the setup file applied, the booted AppModule's PAYOUT_GATEWAY is the sandbox.
// The fake value is not credential-shaped (no secret-named assignment; scripts/security/known-public-secrets.mjs collects nothing from it).
import 'reflect-metadata';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';
import { NestFactory } from '@nestjs/core';
import type { INestApplication } from '@nestjs/common';
import { AppConfig } from '../core/config/app-config';
import { PAYOUT_GATEWAY } from '../modules/payments/gateway/payout-gateway.port';
import { payoutGatewayProvider } from '../modules/payments/gateway/payment-gateways.provider';
import { RazorpayXGateway } from '../modules/payments/gateway/razorpayx.gateway';
import { SandboxPayoutGateway } from '../modules/payments/gateway/sandbox-payout.gateway';

const NAMES = ['RAZORPAYX_KEY_ID', 'RAZORPAYX_KEY_SECRET', 'RAZORPAYX_ACCOUNT_NUMBER', 'RAZORPAYX_WEBHOOK_SECRET',
  'RAZORPAY_KEY_ID', 'RAZORPAY_KEY_SECRET', 'RAZORPAY_WEBHOOK_SECRET', 'RAZORPAY_BUSINESS_ID'];
/** What this test file saw of the provider names when it was loaded — after the setup files, before anything else. */
const VISIBLE_AT_LOAD = NAMES.filter((n) => process.env[n] !== undefined);
const FAKE = 'rzp_test_fake';
const API = resolve(__dirname, '../..');
const SETUP = resolve(API, 'test/no-provider-keys.js');
const fresh = () => randomBytes(24).toString('hex');
/** CommonJS loader for the jest configs and the setup file (they are plain .js modules). */
const load = createRequire(__filename);

describe('PC-56 FOLLOW-19 · the test harness never sees real payment-provider keys', () => {
  it('(1) no RazorpayX / Razorpay name is visible to a test, whatever the shell exported', () => {
    expect(VISIBLE_AT_LOAD).toEqual([]);
  });

  it('(2) test/no-provider-keys.js exists and is a setupFiles entry of every apps/api project and of the worker', () => {
    expect(existsSync(SETUP)).toBe(true);
    const base = load(resolve(API, 'jest.config.js'));
    const utc = load(resolve(API, 'jest.utc.config.js'));
    const projects = [...base.projects, ...utc.projects];
    expect(projects.map((p: { displayName: string }) => p.displayName).sort()).toEqual(['e2e', 'integration', 'unit', 'unit-utc']);
    for (const p of projects) expect([p.displayName, p.setupFiles]).toEqual([p.displayName, ['<rootDir>/../test/no-provider-keys.js']]);
    const worker = load(resolve(API, '../worker/jest.config.js'));
    expect(worker.setupFiles).toEqual(['<rootDir>/../test/no-provider-keys.js']);
    expect(existsSync(resolve(API, '../worker/test/no-provider-keys.js'))).toBe(true);
  });

  it('(3) the hazard is real: a config carrying RAZORPAYX_KEY_ID wires the RazorpayX gateway (constructed only, no call)', () => {
    const resilience = { run: jest.fn(), configure: jest.fn() } as any;
    const cfg = new AppConfig({ NODE_ENV: 'test', DATABASE_URL: 'postgres://127.0.0.1:1/never_dialled', JWT_ACCESS_SECRET: fresh(), RAZORPAYX_KEY_ID: FAKE });
    expect((payoutGatewayProvider as any).useFactory(resilience, cfg)).toBeInstanceOf(RazorpayXGateway);
    expect(resilience.run).not.toHaveBeenCalled();
  });

  describe('(4) the key exported, the setup file applied → the booted AppModule pays through the sandbox', () => {
    const env = { ...process.env };
    let app: INestApplication | undefined;
    beforeAll(() => {
      process.env.NODE_ENV = process.env.NODE_ENV || 'test';
      process.env.JWT_ACCESS_SECRET = process.env.JWT_ACCESS_SECRET || fresh();
      process.env.AUTH_HASH_PEPPER = process.env.AUTH_HASH_PEPPER || fresh();
      process.env.SHARD_COUNT = process.env.SHARD_COUNT || '1';
      process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgres://127.0.0.1:1/follow19_never_dialled';
    });
    afterAll(async () => { await app?.close().catch(() => undefined); process.env = env; });

    it('PAYOUT_GATEWAY is SandboxPayoutGateway', async () => {
      process.env.RAZORPAYX_KEY_ID = FAKE;                    // as a shell that sourced .env would have it
      jest.isolateModules(() => { delete load.cache[SETUP]; load(SETUP); });         // what jest does before this file loads
      expect(NAMES.filter((n) => process.env[n] !== undefined)).toEqual([]);
      const { AppModule } = await import('../app.module');
      app = await NestFactory.create(AppModule, { logger: false, abortOnError: false });
      const gw = app.get(PAYOUT_GATEWAY, { strict: false });
      expect(gw).toBeInstanceOf(SandboxPayoutGateway);
      expect(gw).not.toBeInstanceOf(RazorpayXGateway);
    }, 120_000);
  });
});
