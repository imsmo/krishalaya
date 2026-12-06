// src/__tests__/follow10b-dark-jobs.spec.ts · PC-56 FOLLOW-10b — BUILT, DARK: three idle kv_relay jobs behind three flags that stay OFF.
//
// Static and wiring checks (no database; the live proofs, as kv_relay, are follow10b-dark-jobs.integration.spec.ts and the worker's
// follow6-pending-plan-change.kv-relay.spec.ts):
//   (1) THE THREE FLAGS ARE SEEDED OFF, in BOTH places the house seeds a flag: migration 0267 and seed core/0009. (The migration's row
//       is what a database gets — seeds run after it and `ON CONFLICT DO NOTHING` — so a seed row flipped ON would be invisible to a
//       database check; it is caught here.) Each row is also platform-wide: rollout 100, no rules.
//   (2) EACH api JOB READS ITS FLAG FIRST: while OFF it never touches the kv_relay pool (no connection, so no query at all); while ON it
//       claims through the repository exactly once. The worker job's equivalent is pinned by its own kv_relay spec.
//   (3) THE TWO CLOCKS ARE REGISTERED in SCHEDULED_JOB_REGISTRY (the real AppModule, constructed, not dialled) at the cadence table's
//       intervals — `batch-expiry-alerts` every 6 h (FOLLOW-14; daily before), `equipment-booking-confirm-timeout` every 15 min.
import 'reflect-metadata';
import { readFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';
import { NestFactory } from '@nestjs/core';
import type { INestApplication } from '@nestjs/common';
import { SCHEDULED_JOB_REGISTRY, ScheduledJobRegistry } from '../core/jobs/scheduled-job.registry';
import { CLOCK_CADENCE_MS } from '../core/jobs/clock-cadence';
import { BatchExpiryAlertsJob, BATCH_EXPIRY_ALERTS_FLAG, BATCH_EXPIRY_ALERTS_JOB } from '../modules/catalogue/jobs/batch-expiry-alerts.job';
import { BookingConfirmTimeoutJob, EQUIPMENT_BOOKING_TIMEOUT_FLAG, BOOKING_CONFIRM_TIMEOUT_JOB } from '../modules/equipment/jobs/booking-confirm-timeout.job';

const REPO = resolve(__dirname, '../../../..');
/** A random value made at run time for a setting the app refuses to boot without (nothing is dialled or signed with it). */
const fresh = () => randomBytes(24).toString('hex');
const FLAGS = ['plan_downgrade_apply', 'batch_expiry_alerts', 'equipment_booking_timeout'] as const;

/** The VALUES rows for `key` in an `INSERT INTO feature_flags … VALUES` file (a line that STARTS with `('key',` — a comment or a
 *  `WHERE key IN (…)` naming the key is not a row), each reduced to its tail: `is_enabled, rollout_pct, rules`. */
function rowsOf(sql: string, key: string): string[][] {
  return sql.split('\n').filter((l) => l.trimStart().startsWith(`('${key}',`)).map((line) => {
    const m = /,\s*(true|false)\s*,\s*(\d+)\s*,\s*'([^']*)'\s*\)\s*,?\s*$/.exec(line);
    return m ? [m[1], m[2], m[3]] : ['UNPARSED'];
  });
}

describe('PC-56 FOLLOW-10b · (1) the three new flags are seeded OFF, platform-wide, in the migration and in the seed', () => {
  const migration = readFileSync(resolve(REPO, 'db/migrations/0267_follow10b_dark_jobs_flags_grants.sql'), 'utf8');
  const seed = readFileSync(resolve(REPO, 'db/seeds/core/0009_feature_flags.sql'), 'utf8');
  for (const key of FLAGS) {
    it(`${key}: OFF (is_enabled false, rollout 100, no rules) in 0267 and in seed core/0009`, () => {
      expect([key, 'migration', rowsOf(migration, key)]).toEqual([key, 'migration', [['false', '100', '{}']]]);
      expect([key, 'seed', rowsOf(seed, key)]).toEqual([key, 'seed', [['false', '100', '{}']]]);
    });
  }
  it('the job constants name exactly these flags', () => {
    expect([BATCH_EXPIRY_ALERTS_FLAG, EQUIPMENT_BOOKING_TIMEOUT_FLAG]).toEqual(['batch_expiry_alerts', 'equipment_booking_timeout']);
  });
});

describe('PC-56 FOLLOW-10b · (2) each api job reads its flag first — OFF never touches the kv_relay pool', () => {
  const pool = () => {
    const calls: string[] = [];
    const client = { query: jest.fn(async (sql: string) => { calls.push(sql); return { rows: [] }; }), release: jest.fn() };
    return { calls, client, pool: { connect: jest.fn(async () => client) } };
  };
  const flagsAt = (on: boolean) => ({ isEnabled: jest.fn(async () => on) });

  it('batch-expiry: OFF → switched off, no connection, no claim, no reminder', async () => {
    const p = pool(); const flags = flagsAt(false);
    const repo = { findExpiringSoon: jest.fn() }; const batches = { flagExpiring: jest.fn() };
    const r = await new BatchExpiryAlertsJob(p.pool as never, repo as never, batches as never, flags as never).run();
    expect(r).toEqual({ switchedOff: true, alerted: 0, failed: 0 });
    expect(flags.isEnabled).toHaveBeenCalledWith('batch_expiry_alerts');
    expect([p.pool.connect.mock.calls.length, repo.findExpiringSoon.mock.calls.length, batches.flagExpiring.mock.calls.length]).toEqual([0, 0, 0]);
  });
  it('batch-expiry: ON → one claim through the repository, one reminder per due batch', async () => {
    const p = pool(); const flags = flagsAt(true);
    // FOLLOW-14 F13-5: the claim asks for the milestone days (today + 7 / 1 / 0 in India); each reminder names its milestone
    const now = new Date('2026-12-13T04:00:00Z');   // 09:30 IST on 13/12
    const due = [{ id: 'b1', tenantId: 't1', productId: 'p1', expiryDate: '2026-12-20' }, { id: 'b2', tenantId: 't2', productId: 'p2', expiryDate: '2026-12-13' }];
    const repo = { findExpiringSoon: jest.fn(async () => due) }; const batches = { flagExpiring: jest.fn(async () => true) };
    const r = await new BatchExpiryAlertsJob(p.pool as never, repo as never, batches as never, flags as never).run(undefined, now);
    expect(r).toEqual({ switchedOff: false, alerted: 2, failed: 0 });
    expect(p.calls).toEqual(['BEGIN', 'COMMIT']);
    expect(repo.findExpiringSoon.mock.calls).toEqual([[expect.anything(), ['2026-12-20', '2026-12-14', '2026-12-13'], 500]]);
    expect(batches.flagExpiring.mock.calls).toEqual([['t1', 'b1', 'p1', '2026-12-20', 7], ['t2', 'b2', 'p2', '2026-12-13', 0]]);
  });
  it('confirm-timeout: OFF → switched off, no connection, no claim, nothing cancelled', async () => {
    const p = pool(); const flags = flagsAt(false);
    const repo = { findDueToTimeout: jest.fn() }; const svc = { timeout: jest.fn() };
    const r = await new BookingConfirmTimeoutJob(p.pool as never, repo as never, svc as never, flags as never).run();
    expect(r).toEqual({ switchedOff: true, cancelled: 0, failed: 0 });
    expect(flags.isEnabled).toHaveBeenCalledWith('equipment_booking_timeout');
    expect([p.pool.connect.mock.calls.length, repo.findDueToTimeout.mock.calls.length, svc.timeout.mock.calls.length]).toEqual([0, 0, 0]);
  });
  it('confirm-timeout: ON → one claim, each due hire through EquipmentBookingService.timeout', async () => {
    const p = pool(); const flags = flagsAt(true);
    const repo = { findDueToTimeout: jest.fn(async () => [{ id: 'k1', tenantId: 't1' }]) }; const svc = { timeout: jest.fn(async () => undefined) };
    const r = await new BookingConfirmTimeoutJob(p.pool as never, repo as never, svc as never, flags as never).run();
    expect(r).toEqual({ switchedOff: false, cancelled: 1, failed: 0 });
    expect(svc.timeout.mock.calls).toEqual([['t1', 'k1']]);
  });
});

describe('PC-56 FOLLOW-10b · (3) the two clocks are in SCHEDULED_JOB_REGISTRY at the table\'s cadence', () => {
  const env = { ...process.env };
  let app: INestApplication | undefined;
  beforeAll(() => {
    process.env.NODE_ENV = process.env.NODE_ENV || 'test';
    // throwaway values made at run time (nothing credential-shaped is written in this public repo); nothing is dialled
    process.env.JWT_ACCESS_SECRET = process.env.JWT_ACCESS_SECRET || fresh();
    process.env.AUTH_HASH_PEPPER = process.env.AUTH_HASH_PEPPER || fresh();
    process.env.SHARD_COUNT = process.env.SHARD_COUNT || '1';
    process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgres://127.0.0.1:1/follow10b_never_dialled';
  });
  afterAll(async () => { await app?.close().catch(() => undefined); process.env = env; });

  it('CatalogueModule registers batch-expiry-alerts (every 6 h, FOLLOW-14) and EquipmentModule equipment-booking-confirm-timeout (15 min)', async () => {
    // loaded after beforeAll has set the environment (the hotfix5 registry gate's order), as ES dynamic imports
    const { AppModule } = await import('../app.module');
    const { CatalogueModule } = await import('../modules/catalogue/catalogue.module');
    const { EquipmentModule } = await import('../modules/equipment/equipment.module');
    app = await NestFactory.create(AppModule, { logger: false, abortOnError: false });
    const jobs = app.get<ScheduledJobRegistry>(SCHEDULED_JOB_REGISTRY, { strict: false });
    const before = new Set(jobs.list().map((j) => j.name));
    if (!before.has(BATCH_EXPIRY_ALERTS_JOB)) app.get(CatalogueModule, { strict: false }).onModuleInit();
    if (!before.has(BOOKING_CONFIRM_TIMEOUT_JOB)) app.get(EquipmentModule, { strict: false }).onModuleInit();
    const byName = new Map(jobs.list().map((j) => [j.name, j.intervalMs]));
    expect([BATCH_EXPIRY_ALERTS_JOB, byName.get(BATCH_EXPIRY_ALERTS_JOB)]).toEqual(['batch-expiry-alerts', CLOCK_CADENCE_MS['batch-expiry-alerts']]);
    expect([BOOKING_CONFIRM_TIMEOUT_JOB, byName.get(BOOKING_CONFIRM_TIMEOUT_JOB)]).toEqual(['equipment-booking-confirm-timeout', CLOCK_CADENCE_MS['equipment-booking-confirm-timeout']]);
    expect([CLOCK_CADENCE_MS['batch-expiry-alerts'], CLOCK_CADENCE_MS['equipment-booking-confirm-timeout']]).toEqual([6 * 60 * 60_000, 15 * 60_000]);   // FOLLOW-14 F13-5: a milestone is one IST day; repeat ticks are no-ops
  }, 120_000);
});
