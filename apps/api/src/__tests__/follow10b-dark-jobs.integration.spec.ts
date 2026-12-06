// src/__tests__/follow10b-dark-jobs.integration.spec.ts · PC-56 FOLLOW-10b P-2 / P-3 (+ P-1's report) — BUILT, DARK, PROVEN AS kv_relay.
//
// FOLLOW-7 found two kv_relay jobs dead twice over: nothing instantiated them, and kv_relay held nothing on their tables (S-2
// product_batches, S-3 equipment_bookings; 0079 REVOKE ALL). FOLLOW-10b registers both as cadence clocks, behind NEW flags seeded OFF
// (0267), and grants kv_relay SELECT on exactly the columns each claim reads. This spec ticks each clock on a pool that LOGS IN AS
// kv_relay (production's role for the ScheduledJobsRunner) over the database the harness builds from the real chain:
//   (1) the flags as seeded (OFF): the tick never connects to the kv_relay pool — no query at all — and nothing changes;
//   (2) batch_expiry_alerts ON (this test database only, switched back OFF after): ONE `catalogue.batch_expiring` reminder per due batch
//       (FOLLOW-14: due = on a 7 / 1 / 0-day milestone),
//       through the outbox (Law 4), and none for a batch that is not due (far expiry, recalled, sold out, deleted);
//   (3) equipment_booking_timeout ON (likewise): a hire still `requested` | `quoted` past its time is cancelled (`confirm_timeout`,
//       through the state machine, Law 5) with its `equipment.booking_cancelled` event; a future, a confirmed (escrow held) and an
//       already-cancelled hire are untouched; and the wallet is never called — NO MONEY MOVES;
//   (4) P-1's pre-check: db/scripts/report-pending-plan-changes.js, run for real, lists an overdue downgrade and changes nothing.
import { randomBytes, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { Pool } from 'pg';
import { makeTenant, makeUser } from '../../test/helpers/fixtures';
import { AppConfig } from '../core/config/app-config';
import { PgPoolProvider } from '../core/database/pg-pool.provider';
import { ShardRouter } from '../core/sharding/shard-router';
import { PgUnitOfWork } from '../core/database/unit-of-work.pg';
import { PgReadReplicaProvider } from '../core/database/read-replica.pg';
import { PgOutboxWriter } from '../core/outbox/outbox.writer.pg';
import { PgIdempotencyService } from '../core/idempotency/idempotency.service.pg';
import { PromMetrics } from '../core/observability/metrics.prom';
import { AuditWriter } from '../core/audit/audit.writer';
import { InMemoryCacheService } from '../core/cache/cache.service.in-memory';
import { FlagsService } from '../core/feature-flags/flags.service';
import { ProductBatchRepository } from '../modules/catalogue/repositories/product-batch.repository';
import { ProductRepository } from '../modules/catalogue/repositories/product.repository';
import { ProductBatchService } from '../modules/catalogue/services/product-batch.service';
import { BatchExpiryAlertsClock, BATCH_EXPIRY_ALERTS_FLAG } from '../modules/catalogue/jobs/batch-expiry-alerts.job';
import { istCalendarDay } from '../core/jobs/date-window';
import { EquipmentAssetRepository } from '../modules/equipment/repositories/equipment-asset.repository';
import { EquipmentRateRepository } from '../modules/equipment/repositories/equipment-rate.repository';
import { EquipmentBookingRepository } from '../modules/equipment/repositories/equipment-booking.repository';
import { EquipmentBookingService } from '../modules/equipment/services/equipment-booking.service';
import { BookingConfirmTimeoutClock, EQUIPMENT_BOOKING_TIMEOUT_FLAG } from '../modules/equipment/jobs/booking-confirm-timeout.job';
import { cadenceOf } from '../core/jobs/clock-cadence';

const APP_URL = process.env.DATABASE_URL;
const ADMIN_URL = process.env.DATABASE_ADMIN_URL;
const run = APP_URL && ADMIN_URL ? describe : describe.skip;
const REPO = resolve(__dirname, '../../../..');
/** A random value made at run time for a setting AppConfig requires (nothing is signed with it). */
const fresh = () => randomBytes(24).toString('hex');

run('PC-56 FOLLOW-10b · two idle jobs, built and dark: OFF runs no query; ON does exactly the domain\'s act (integration, kv_relay login)', () => {
  let admin: Pool; let relay: Pool; let pools: PgPoolProvider; let cache: InMemoryCacheService;
  let batchClock: BatchExpiryAlertsClock; let timeoutClock: BookingConfirmTimeoutClock;
  let bookingRepo: EquipmentBookingRepository; let rentals: EquipmentBookingService;
  const walletCalls: string[] = [];
  const tenant = randomUUID(); const owner = randomUUID(); const renter = randomUUID();
  const B: Record<string, string> = {};   // product batches
  const K: Record<string, string> = {};   // equipment bookings
  const now = new Date();

  /** The kv_relay pool, counting connections: OFF must never open one (so it can run no query). */
  let relayConnects = 0;
  const countingRelay = () => ({ connect: async () => { relayConnects += 1; return relay.connect(); } }) as unknown as Pool;
  const setFlag = async (key: string, on: boolean) => {
    await admin.query(`UPDATE feature_flags SET is_enabled = $2, rollout_pct = 100, rules = '{}'::jsonb WHERE key = $1`, [key, on]);
    for (const k of [`flag:${key}`, `flagstale:${key}`]) await cache.del(k);
  };
  const events = async (ids: string[], type: string) => (await admin.query(
    `SELECT aggregate_id::text AS id, count(*)::int AS n FROM outbox_events WHERE aggregate_id = ANY($1::uuid[]) AND event_type = $2 GROUP BY 1`, [ids, type])).rows
    .reduce((m: Record<string, number>, r: { id: string; n: number }) => ({ ...m, [r.id]: r.n }), {});
  const statusOf = async (id: string) => (await admin.query(`SELECT status::text AS s FROM equipment_bookings WHERE id = $1`, [id])).rows[0].s as string;

  beforeAll(async () => {
    admin = new Pool({ connectionString: ADMIN_URL });
    await admin.query(`ALTER ROLE kv_relay WITH LOGIN PASSWORD 'dev'`);
    const u = new URL(APP_URL as string); u.username = 'kv_relay'; u.password = 'dev';
    relay = new Pool({ connectionString: u.toString(), max: 2, application_name: 'follow10b-relay' });

    const config = new AppConfig({ NODE_ENV: 'test', DATABASE_URL: APP_URL, JWT_ACCESS_SECRET: fresh(), AUTH_HASH_PEPPER: fresh(), SHARD_COUNT: '1' });
    pools = new PgPoolProvider(config);
    const shards = new ShardRouter(config);
    const uow = new PgUnitOfWork(pools, shards);
    const replica = new PgReadReplicaProvider(pools, shards);
    const outbox = new PgOutboxWriter(); const idem = new PgIdempotencyService(pools); const metrics = new PromMetrics(); const audit = new AuditWriter(pools);
    cache = new InMemoryCacheService();
    const flags = new FlagsService(pools, cache);
    const batchRepo = new ProductBatchRepository(replica as never);
    const batches = new ProductBatchService(uow, outbox, idem, metrics, audit, batchRepo, new ProductRepository(replica as never));
    batchClock = new BatchExpiryAlertsClock(cadenceOf('batch-expiry-alerts'), batchRepo, batches, flags);
    // THE WALLET IS A TRIPWIRE: the timeout moves no money, so any call is recorded and refused
    const wallet = new Proxy({}, { get: (_t, p) => (...args: unknown[]) => { walletCalls.push(String(p)); void args; throw new Error('FOLLOW-10b: no money may move'); } });
    bookingRepo = new EquipmentBookingRepository(replica as never);
    rentals = new EquipmentBookingService(uow, outbox, idem, metrics, audit, config, wallet as never, bookingRepo,
      new EquipmentAssetRepository(replica as never), new EquipmentRateRepository(replica as never));
    timeoutClock = new BookingConfirmTimeoutClock(cadenceOf('equipment-booking-confirm-timeout'), bookingRepo, rentals, flags);

    await makeTenant(admin, tenant, 'FOLLOW-10b'); await makeUser(admin, owner); await makeUser(admin, renter);
    const category = (await admin.query(`SELECT id FROM categories ORDER BY created_at, id LIMIT 1`)).rows[0].id;
    const product = (await admin.query(`INSERT INTO products (category_id, default_name, default_unit, is_active) VALUES ($1, 'Seed drill input f10b', 'kg', true) RETURNING id`, [category])).rows[0].id;
    const batch = async (name: string, expiryOffsetDays: number, extra: { qty?: number; recalled?: boolean; deleted?: boolean } = {}) => {
      B[name] = (await admin.query(
        `INSERT INTO product_batches (tenant_id, product_id, seller_user_id, batch_no, expiry_date, qty_received, qty_remaining, unit_code, is_recalled, deleted_at)
         VALUES ($1, $2, $3, $4, $9::date + $5::int, 10, $6, 'kg', $7, CASE WHEN $8 THEN now() END) RETURNING id`,
        [tenant, product, owner, `F10B-${name}-${randomUUID().slice(0, 6)}`, expiryOffsetDays, extra.qty ?? 5, extra.recalled ?? false, extra.deleted ?? false,
          istCalendarDay(now)])).rows[0].id;
    };
    // PC-56 FOLLOW-14 F13-5: reminders are MILESTONES (7 / 1 / 0 days before expiry, IST days), so the due batch sits on the 7-day
    // milestone (it was 10 days out under the old 30-day drip), and so do the recalled / sold-out / deleted ones — each is still refused
    // by its own filter, not merely by being off a milestone. An already-expired batch is no longer reminded (it was, daily).
    await batch('soon', 7); await batch('expired', -3); await batch('far', 400);
    await batch('recalled', 7, { recalled: true }); await batch('soldOut', 7, { qty: 0 }); await batch('deleted', 7, { deleted: true });

    const asset = (await admin.query(`INSERT INTO equipment_assets (tenant_id, owner_user_id, category_id, reg_no) VALUES ($1, $2, $3, 'GJ01F10B') RETURNING id`, [tenant, owner, category])).rows[0].id;
    const booking = async (name: string, status: string, hoursFromNow: number, advance = 0) => {
      K[name] = (await admin.query(
        `INSERT INTO equipment_bookings (tenant_id, booking_no, renter_user_id, asset_id, rate_basis, rate_minor, est_quantity, scheduled_at, status, advance_minor)
         VALUES ($1, $2, $3, $4, 'per_hour', 50000, 4, now() + make_interval(hours => $5), $6::rental_status, $7) RETURNING id`,
        [tenant, `F10B-${name}-${randomUUID().slice(0, 8)}`, renter, asset, hoursFromNow, status, advance])).rows[0].id;
    };
    await booking('requestedLate', 'requested', -3); await booking('quotedLate', 'quoted', -2, 80000);
    await booking('requestedFuture', 'requested', 24); await booking('confirmedLate', 'confirmed', -2, 80000);
    await booking('cancelledLate', 'cancelled', -5);
    await booking('confirmedDaysLate', 'confirmed', -72, 120000);   // HARDEN-2 L41: long overdue, escrow held
    for (const k of [BATCH_EXPIRY_ALERTS_FLAG, EQUIPMENT_BOOKING_TIMEOUT_FLAG]) await setFlag(k, false);   // as seeded
  });
  afterAll(async () => {
    for (const k of [BATCH_EXPIRY_ALERTS_FLAG, EQUIPMENT_BOOKING_TIMEOUT_FLAG]) await admin?.query(`UPDATE feature_flags SET is_enabled = false WHERE key = $1`, [k]).catch(() => undefined);
    await admin?.query(`UPDATE outbox_events SET status='published', published_at=now() WHERE status='pending' AND tenant_id = $1`, [tenant]).catch(() => undefined);
    await relay?.end(); await pools?.onModuleDestroy(); await admin?.end();
  });

  it('the clocks tick on a kv_relay login, and both flags are seeded OFF', async () => {
    expect((await relay.query(`SELECT current_user AS u`)).rows[0].u).toBe('kv_relay');
    expect((await admin.query(`SELECT key, is_enabled FROM feature_flags WHERE key = ANY($1::text[]) ORDER BY key`, [[BATCH_EXPIRY_ALERTS_FLAG, EQUIPMENT_BOOKING_TIMEOUT_FLAG]])).rows)
      .toEqual([{ key: 'batch_expiry_alerts', is_enabled: false }, { key: 'equipment_booking_timeout', is_enabled: false }]);
  });

  it('(1) OFF: neither clock opens a kv_relay connection (no query at all); no reminder, no hire changed, no money', async () => {
    relayConnects = 0;
    expect(await batchClock.tick(countingRelay(), now)).toEqual({ switchedOff: true, alerted: 0, failed: 0 });
    expect(await timeoutClock.tick(countingRelay(), now)).toEqual({ switchedOff: true, cancelled: 0, failed: 0 });
    await batchClock.run(countingRelay()); await timeoutClock.run(countingRelay());   // the runner's entry point says the same
    expect(relayConnects).toBe(0);
    expect(await events(Object.values(B), 'catalogue.batch_expiring')).toEqual({});
    expect(await events(Object.values(K), 'equipment.booking_cancelled')).toEqual({});
    expect(await Promise.all(['requestedLate', 'quotedLate', 'requestedFuture', 'confirmedLate', 'cancelledLate'].map((k) => statusOf(K[k]))))
      .toEqual(['requested', 'quoted', 'requested', 'confirmed', 'cancelled']);
    expect(walletCalls).toEqual([]);
  });

  it('(2) batch_expiry_alerts ON (this database only): one reminder per due batch, through the outbox; none for a batch that is not due', async () => {
    await setFlag(BATCH_EXPIRY_ALERTS_FLAG, true);
    try {
      const r = await batchClock.tick(countingRelay(), now);
      expect(r.switchedOff).toBe(false);
      expect(r.failed).toBe(0);
      expect(await events(Object.values(B), 'catalogue.batch_expiring')).toEqual({ [B.soon]: 1 });   // FOLLOW-14: the expired one is past its milestones
      const ev = (await admin.query(`SELECT tenant_id::text AS t, aggregate_type AS a, payload FROM outbox_events WHERE aggregate_id = $1 AND event_type = 'catalogue.batch_expiring'`, [B.soon])).rows[0];
      expect(ev).toMatchObject({ t: tenant, a: 'product_batch', payload: { v: 1, batchId: B.soon, daysBefore: 7 } });
      // the job changes no batch
      expect((await admin.query(`SELECT count(*)::int AS n FROM product_batches WHERE id = ANY($1::uuid[]) AND updated_at > created_at`, [Object.values(B)])).rows[0].n).toBe(0);
    } finally { await setFlag(BATCH_EXPIRY_ALERTS_FLAG, false); }
  });

  it('(3) equipment_booking_timeout ON (this database only): late requested/quoted hires are cancelled through the state machine; nothing else moves, no money', async () => {
    await setFlag(EQUIPMENT_BOOKING_TIMEOUT_FLAG, true);
    try {
      const r = await timeoutClock.tick(countingRelay(), new Date());
      expect(r.switchedOff).toBe(false);
      expect(r.failed).toBe(0);
      expect(await Promise.all(['requestedLate', 'quotedLate', 'requestedFuture', 'confirmedLate', 'cancelledLate'].map((k) => statusOf(K[k]))))
        .toEqual(['cancelled', 'cancelled', 'requested', 'confirmed', 'cancelled']);
      expect(await events(Object.values(K), 'equipment.booking_cancelled')).toEqual({ [K.requestedLate]: 1, [K.quotedLate]: 1 });
      const ev = (await admin.query(`SELECT payload FROM outbox_events WHERE aggregate_id = $1 AND event_type = 'equipment.booking_cancelled'`, [K.quotedLate])).rows[0];
      expect(ev.payload).toMatchObject({ v: 1, reason: 'confirm_timeout' });
      expect(walletCalls).toEqual([]);
      expect((await admin.query(`SELECT count(*)::int AS n FROM ledger_transactions WHERE reference_id = ANY($1::uuid[])`, [Object.values(K)])).rows[0].n).toBe(0);
      expect((await admin.query(`SELECT advance_minor::text AS a FROM equipment_bookings WHERE id = $1`, [K.quotedLate])).rows[0].a).toBe('80000');
      // a second tick finds nothing more to do for these hires
      await timeoutClock.tick(countingRelay(), new Date());
      expect(await events(Object.values(K), 'equipment.booking_cancelled')).toEqual({ [K.requestedLate]: 1, [K.quotedLate]: 1 });
    } finally { await setFlag(EQUIPMENT_BOOKING_TIMEOUT_FLAG, false); }
  });

  it('(5) HARDEN-2 L41 · an OVERDUE CONFIRMED hire (escrow held) is never touched by the timeout job: not claimed, not cancelled — even when handed to timeout() directly — no event, no money', async () => {
    const snap = async (id: string) => (await admin.query(`SELECT status::text AS s, advance_minor::text AS a, updated_at, deleted_at FROM equipment_bookings WHERE id = $1`, [id])).rows[0];
    const confirmed = [K.confirmedLate, K.confirmedDaysLate];
    const before = await Promise.all(confirmed.map(snap));
    expect(before.map((b) => b.s)).toEqual(['confirmed', 'confirmed']);
    await setFlag(EQUIPMENT_BOOKING_TIMEOUT_FLAG, true);
    try {
      // the claim, as kv_relay, a week in the future (everything is overdue by then): no confirmed hire is in it
      const c = await relay.connect();
      try {
        await c.query('BEGIN');
        const due = await bookingRepo.findDueToTimeout({ query: (sql: string, params?: unknown[]) => c.query(sql, params as any[]) as any, tenantId: '', userId: 'system' } as never,
          new Date(Date.now() + 7 * 24 * 3600_000), 100_000);
        expect(due.map((d) => d.id).filter((id) => confirmed.includes(id))).toEqual([]);
      } finally { await c.query('ROLLBACK'); c.release(); }
      // a real tick, then the service's own timeout() handed the confirmed hires directly: its FOR UPDATE re-read refuses to act
      expect((await timeoutClock.tick(countingRelay(), new Date())).failed).toBe(0);
      for (const id of confirmed) await rentals.timeout(tenant, id);
      expect(await Promise.all(confirmed.map(snap))).toEqual(before);
      expect(await events(confirmed, 'equipment.booking_cancelled')).toEqual({});
      expect(walletCalls).toEqual([]);
      expect((await admin.query(`SELECT count(*)::int AS n FROM ledger_transactions WHERE reference_id = ANY($1::uuid[])`, [confirmed])).rows[0].n).toBe(0);
    } finally { await setFlag(EQUIPMENT_BOOKING_TIMEOUT_FLAG, false); }
  });

  it('(4) P-1\'s pre-check: the report script lists an overdue downgrade, read-only — the row is unchanged after it ran', async () => {
    const sub = randomUUID();
    const plan = async (price: number) => (await admin.query(
      `INSERT INTO plans (code, default_name, country_code, currency_code, monthly_price_minor, annual_price_minor) VALUES ($1, 'F10B plan', 'IN', 'INR', $2::bigint, 0) RETURNING id, code`,
      ['f' + randomUUID().replace(/-/g, '').slice(0, 10), price])).rows[0] as { id: string; code: string };
    const growth = await plan(99900); const starter = await plan(49900);
    await admin.query(`INSERT INTO subscriptions (id, tenant_id, plan_id, status, billing_cycle, price_minor, currency_code, current_period_start, current_period_end,
                                                  pending_plan_id, pending_effective_date, pending_price_minor, pending_reason)
                       VALUES ($1, $2, $3, 'active', 'monthly', 99900, 'INR', current_date - 40, current_date - 10, $4, current_date - 10, 49900, 'period end')`,
      [sub, tenant, growth.id, starter.id]);
    const snap = async () => (await admin.query(`SELECT plan_id, price_minor::text, pending_plan_id, pending_effective_date::text, updated_at FROM subscriptions WHERE id = $1`, [sub])).rows[0];
    const before = await snap();
    const asOf = (await admin.query(`SELECT current_date::text AS d`)).rows[0].d as string;
    const out = execFileSync(process.execPath, [resolve(REPO, 'db/scripts/report-pending-plan-changes.js'), '--json', '--as-of', asOf], {
      cwd: REPO, encoding: 'utf8', env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', USER: process.env.USER ?? '', ...(process.env.PGUSER ? { PGUSER: process.env.PGUSER } : {}),
             MIGRATION_DATABASE_URL: ADMIN_URL as string, LOG_FORMAT: 'json' },
    });
    const report = JSON.parse(out) as { asOf: string; downgrades: Array<Record<string, unknown>> };
    expect(report.asOf).toBe(asOf);
    expect(report.downgrades.find((d) => d.subscription_id === sub)).toEqual({
      tenant_id: tenant, subscription_id: sub, from_plan: growth.code, to_plan: starter.code, scheduled_date: expect.any(String), days_overdue: 10,
      from_price_minor: '99900', to_price_minor: '49900', currency_code: 'INR', change_row_waiting: false,
    });
    expect(await snap()).toEqual(before);
  });
});
