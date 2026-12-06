// src/__tests__/follow14-dark-jobs-speak.integration.spec.ts · PC-56 FOLLOW-14 — THE DARK JOBS SPEAK CORRECTLY, PROVEN LIVE.
//
// Over the database the harness builds from the real chain (0001–0271 + seeds), every flag as seeded (OFF), a flag switched on ONLY inside
// this spec and switched back after. The clocks tick on a pool that LOGS IN AS kv_relay (the runner's role).
//   F13-1 the settlement day is the India calendar day. The WHOLE stack (kv_app unit of work, kv_relay claim, the dry-run script) is run
//         twice: with the DATABASE SESSION's TimeZone forced to UTC, and forced to Asia/Kolkata. Both times a line at 18:29Z belongs to that
//         IST day and one at 18:30Z to the next — the statement links exactly the IST day's lines, and the dry run lists the same.
//   F13-4 a person's own cancel is never notified to them (live payload → the real fan-out handler's recipients); the timeout tells both.
//   F13-5 batch reminders are milestones (7 / 1 / 0 days, IST), one per (batch, milestone), durable in batch_expiry_reminders: a second
//         tick the same day writes nothing; a later milestone day writes only the new milestone.
//   0271  kv_relay holds exactly plans (id, default_name); batch_expiry_reminders is kv_app SELECT + INSERT only, RLS forced.
// (F13-3's live proof — the worker's own kv_relay client — is apps/worker/src/__tests__/follow14-plan-change-notice.kv-relay.spec.ts.)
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
import { TranslationService } from '../core/i18n/translation.service';
import { addDays, istCalendarDay } from '../core/jobs/date-window';
import { cadenceOf } from '../core/jobs/clock-cadence';
import { SettlementLineRepository } from '../modules/payments/repositories/settlement-line.repository';
import { SettlementStatementRepository } from '../modules/payments/repositories/settlement-statement.repository';
import { TradeInvoiceRepository } from '../modules/payments/repositories/trade-invoice.repository';
import { DocumentPdfService } from '../modules/payments/services/document-pdf.service';
import { SettlementStatementService } from '../modules/payments/services/settlement-statement.service';
import { SettlementStatementsCadenceJob, SETTLEMENT_STATEMENTS_NIGHTLY_FLAG } from '../modules/payments/jobs/settlement-statements.cadence-job';
import { ProductBatchRepository } from '../modules/catalogue/repositories/product-batch.repository';
import { ProductRepository } from '../modules/catalogue/repositories/product.repository';
import { ProductBatchService } from '../modules/catalogue/services/product-batch.service';
import { BatchExpiryAlertsClock, BATCH_EXPIRY_ALERTS_FLAG } from '../modules/catalogue/jobs/batch-expiry-alerts.job';
import { EquipmentAssetRepository } from '../modules/equipment/repositories/equipment-asset.repository';
import { EquipmentRateRepository } from '../modules/equipment/repositories/equipment-rate.repository';
import { EquipmentBookingRepository } from '../modules/equipment/repositories/equipment-booking.repository';
import { EquipmentBookingService } from '../modules/equipment/services/equipment-booking.service';
import { NOTIFICATION_EVENT_MAP } from '../modules/communication/events/notification-event-map';
import { DomainEventFanoutHandler } from '../modules/communication/events/handlers/domain-event-fanout.handler';

const APP_URL = process.env.DATABASE_URL;
const ADMIN_URL = process.env.DATABASE_ADMIN_URL;
const run = APP_URL && ADMIN_URL ? describe : describe.skip;
const REPO = resolve(__dirname, '../../../..');
/** A random value made at run time for a setting AppConfig requires, and for the scratch kv_relay login (nothing real is signed with it). */
const fresh = () => randomBytes(24).toString('hex');
/** The same database URL with the SESSION TimeZone forced (libpq `options`), so the server's own default never decides the day. */
const withTz = (url: string, tz: string) => { const u = new URL(url); u.searchParams.set('options', `-c TimeZone=${tz}`); return u.toString(); };

run('PC-56 FOLLOW-14 · the dark jobs speak correctly (integration, kv_relay login, session TimeZone UTC and Asia/Kolkata)', () => {
  let admin: Pool; let relayPassword: string; let cache: InMemoryCacheService;
  const closers: Array<() => Promise<unknown>> = [];
  let flagsBefore: Array<{ key: string; is_enabled: boolean; rollout_pct: number; rules: unknown }> = [];
  const relayUrl = (tz: string) => { const u = new URL(withTz(APP_URL as string, tz)); u.username = 'kv_relay'; u.password = relayPassword; return u.toString(); };
  const clearFlagCache = async (key: string) => { for (const k of [`flag:${key}`, `flagstale:${key}`]) await cache.del(k); };
  const setFlag = async (key: string, on: boolean) => {
    await admin.query(`UPDATE feature_flags SET is_enabled = $2, rollout_pct = 100, rules = '{}'::jsonb WHERE key = $1`, [key, on]);
    await clearFlagCache(key);
  };

  /** The app's stack, every pool's session TimeZone forced to `tz`. */
  function stack(tz: string) {
    const cfg = new AppConfig({ NODE_ENV: 'test', DATABASE_URL: withTz(APP_URL as string, tz), JWT_ACCESS_SECRET: fresh(), AUTH_HASH_PEPPER: fresh(), SHARD_COUNT: '1' });
    const pools = new PgPoolProvider(cfg); closers.push(() => pools.onModuleDestroy());
    const relay = new Pool({ connectionString: relayUrl(tz), max: 2, application_name: `follow14-relay-${tz}` }); closers.push(() => relay.end());
    const shards = new ShardRouter(cfg);
    const uow = new PgUnitOfWork(pools, shards);
    const replica = new PgReadReplicaProvider(pools, shards);
    const metrics = new PromMetrics(); const audit = new AuditWriter(pools); const outbox = new PgOutboxWriter(); const idem = new PgIdempotencyService(pools);
    const flags = new FlagsService(pools, cache);
    const lineRepo = new SettlementLineRepository();
    const stmtRepo = new SettlementStatementRepository(replica as never);
    const docPdf = new DocumentPdfService(uow, metrics, flags, null as never, stmtRepo, new TradeInvoiceRepository(replica as never), new TranslationService(), null as never);
    const statements = new SettlementStatementService(uow, metrics, audit, lineRepo, stmtRepo, docPdf);
    return { cfg, pools, relay, uow, replica, metrics, audit, outbox, idem, flags,
      nightly: new SettlementStatementsCadenceJob(86_400_000, lineRepo, statements, flags) };
  }

  beforeAll(async () => {
    admin = new Pool({ connectionString: ADMIN_URL });
    flagsBefore = (await admin.query(`SELECT key, is_enabled, rollout_pct, rules FROM feature_flags WHERE key = ANY($1::text[]) ORDER BY key`,
      [[SETTLEMENT_STATEMENTS_NIGHTLY_FLAG, BATCH_EXPIRY_ALERTS_FLAG, 'equipment_booking_timeout', 'plan_downgrade_apply', 'settlement_cycles']])).rows;
    relayPassword = fresh();   // hex only: safe inside the literal below
    await admin.query(`ALTER ROLE kv_relay WITH LOGIN PASSWORD '${relayPassword}'`);
    cache = new InMemoryCacheService();
  }, 30000);

  afterAll(async () => {
    for (const f of flagsBefore) {
      await admin?.query(`UPDATE feature_flags SET is_enabled = $2, rollout_pct = $3, rules = $4::jsonb WHERE key = $1`,
        [f.key, f.is_enabled, f.rollout_pct, JSON.stringify(f.rules)]).catch(() => undefined);
    }
    for (const c of closers.reverse()) await c().catch(() => undefined);
    await admin?.end();
  });

  it('the flags its paths sit behind are seeded OFF', () => {
    expect(flagsBefore.map((f) => [f.key, f.is_enabled])).toEqual([
      ['batch_expiry_alerts', false], ['equipment_booking_timeout', false], ['plan_downgrade_apply', false], ['settlement_cycles', false], ['settlement_statements_nightly', false]]);
  });

  // ---------------------------------------------------------------------------------------------------------------------------------
  // F13-1 — one IST day per session TimeZone; days no other spec writes lines on
  // ---------------------------------------------------------------------------------------------------------------------------------
  describe.each([
    ['UTC', '2025-05-14'],
    ['Asia/Kolkata', '2025-05-21'],
  ])('F13-1 · session TimeZone %s: the night of IST day %s', (tz, DAY) => {
    const tenant = randomUUID(); const L: Record<string, string> = {};
    let s: ReturnType<typeof stack>; let seller: string;
    const NEXT = addDays(DAY, 1);
    const NOW = new Date(`${NEXT}T02:00:00Z`);   // 07:30 IST on the next day: the clock's "yesterday" is DAY
    const stmtLines = async () => (await admin.query(
      `SELECT l.order_id::text AS o, s.period_start::text AS ps, s.period_end::text AS pe FROM settlement_lines l LEFT JOIN settlement_statements s ON s.id = l.statement_id
        WHERE l.tenant_id = $1 ORDER BY l.created_at`, [tenant])).rows as Array<{ o: string; ps: string | null; pe: string | null }>;
    const dryRun = () => JSON.parse(execFileSync(process.execPath, [resolve(REPO, 'db/scripts/report-settlement-statements-nightly.js'), '--json', '--as-of', NEXT], {
      cwd: REPO, encoding: 'utf8', env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', USER: process.env.USER ?? '',
        MIGRATION_DATABASE_URL: withTz(ADMIN_URL as string, tz), LOG_FORMAT: 'json' },
    })) as { window: { from: string; to: string }; night: Array<Record<string, unknown>>; neverPickedUp: Array<Record<string, unknown>> };

    beforeAll(async () => {
      s = stack(tz);
      await makeTenant(admin, tenant, `F14 IST day ${tz}`);
      seller = await makeUser(admin, randomUUID());
      const prev = addDays(DAY, -1);
      for (const [k, at, gross] of [
        ['before', `${prev}T18:29:59Z`, 1],    // 23:59:59 IST on the day before → NOT this day
        ['first', `${prev}T18:30:00Z`, 10],    // 00:00 IST on DAY → this day
        ['last', `${DAY}T18:29:00Z`, 100],     // 23:59 IST on DAY → this day
        ['after', `${DAY}T18:30:00Z`, 1000],   // 00:00 IST on the next day → NOT this day
      ] as const) {
        L[k] = randomUUID();
        await admin.query(`INSERT INTO settlement_lines (tenant_id, seller_user_id, order_id, gross_minor, net_minor, created_at) VALUES ($1, $2, $3, $4, $4, $5::timestamptz)`,
          [tenant, seller, L[k], gross, at]);
      }
    }, 30000);

    it('every pool really runs in that session TimeZone', async () => {
      expect((await s.relay.query('SHOW TimeZone')).rows[0].TimeZone).toBe(tz);
      expect((await s.uow.run(tenant, (tx) => tx.query<{ TimeZone: string }>('SHOW TimeZone'), { userId: 'system' })).rows[0].TimeZone).toBe(tz);
    });

    it('the dry run (real script, this session TimeZone) lists exactly the two IST-day lines; 18:29:59Z of the day before is backlog', () => {
      const r = dryRun();
      expect(r.window).toEqual({ from: DAY, to: NEXT });
      expect(r.night.filter((x) => x.tenant_id === tenant).map((x) => [x.seller_user_id, x.lines, x.gross_minor, x.action])).toEqual([[seller, 2, '110', 'statement']]);
      expect(r.neverPickedUp.find((x) => x.tenant_id === tenant)).toEqual({ tenant_id: tenant, lines: 1, sellers: 1, oldest_line_day: addDays(DAY, -1) });
    });

    it('ON: ONE statement for the IST day, linking 18:30Z (the day before, UTC) and 18:29Z — never 18:29:59Z before it or 18:30Z after it', async () => {
      await setFlag(SETTLEMENT_STATEMENTS_NIGHTLY_FLAG, true);
      try {
        const r = await s.nightly.tick(s.relay, NOW);
        expect([r.switchedOff, r.from, r.to, r.failed]).toEqual([false, DAY, NEXT, 0]);
      } finally { await setFlag(SETTLEMENT_STATEMENTS_NIGHTLY_FLAG, false); }
      expect(await stmtLines()).toEqual([
        { o: L.before, ps: null, pe: null },
        { o: L.first, ps: DAY, pe: NEXT },
        { o: L.last, ps: DAY, pe: NEXT },
        { o: L.after, ps: null, pe: null },
      ]);
      expect((await admin.query(`SELECT gross_minor::text AS g FROM settlement_statements WHERE tenant_id = $1`, [tenant])).rows).toEqual([{ g: '110' }]);
    });
  });

  // ---------------------------------------------------------------------------------------------------------------------------------
  // F13-4 — the canceller is never told
  // ---------------------------------------------------------------------------------------------------------------------------------
  describe('F13-4 · a person is never notified of their own cancel', () => {
    const tenant = randomUUID(); const owner = randomUUID(); const renter = randomUUID(); const desk = randomUUID();
    let rentals: EquipmentBookingService; const K: Record<string, string> = {};
    const walletCalls: string[] = [];
    const row = NOTIFICATION_EVENT_MAP.find((r) => r.outboxType === 'equipment.booking_cancelled')!;
    /** The real fan-out handler over the real outbox payload: who it would notify. */
    async function notifiedFor(booking: string): Promise<{ payload: Record<string, unknown>; recipients: string[] | null }> {
      const ev = (await admin.query(`SELECT id::text AS id, payload FROM outbox_events WHERE aggregate_id = $1 AND event_type = 'equipment.booking_cancelled'`, [booking])).rows;
      expect(ev).toHaveLength(1);
      const fanout = jest.fn(async () => undefined);
      await new DomainEventFanoutHandler(row, { fanout } as never).handle({ id: ev[0].id, tenantId: tenant, aggregateType: 'equipment_booking', aggregateId: booking,
        eventType: 'equipment.booking_cancelled', payload: ev[0].payload }, {} as never);
      return { payload: ev[0].payload, recipients: fanout.mock.calls.length ? (fanout.mock.calls[0] as unknown as [unknown, { recipients: string[] }])[1].recipients : null };
    }

    beforeAll(async () => {
      const s = stack('Asia/Kolkata');
      const wallet = new Proxy({}, { get: (_t, p) => (...args: unknown[]) => { walletCalls.push(String(p)); void args; throw new Error('FOLLOW-14: no money may move'); } });
      const bookingRepo = new EquipmentBookingRepository(s.replica as never);
      rentals = new EquipmentBookingService(s.uow, s.outbox, s.idem, s.metrics, s.audit, s.cfg, wallet as never, bookingRepo,
        new EquipmentAssetRepository(s.replica as never), new EquipmentRateRepository(s.replica as never));
      await makeTenant(admin, tenant, 'F14 equipment'); for (const u of [owner, renter, desk]) await makeUser(admin, u);
      const category = (await admin.query(`SELECT id FROM categories ORDER BY created_at, id LIMIT 1`)).rows[0].id;
      const asset = (await admin.query(`INSERT INTO equipment_assets (tenant_id, owner_user_id, category_id, reg_no) VALUES ($1, $2, $3, 'GJ01F14') RETURNING id`, [tenant, owner, category])).rows[0].id;
      for (const k of ['byRenter', 'byOwner', 'byDesk', 'byTimeout']) {
        K[k] = (await admin.query(
          `INSERT INTO equipment_bookings (tenant_id, booking_no, renter_user_id, asset_id, rate_basis, rate_minor, est_quantity, scheduled_at, status, advance_minor)
           VALUES ($1, $2, $3, $4, 'per_hour', 50000, 4, now() + make_interval(hours => $5), 'requested', 0) RETURNING id`,
          [tenant, `F14-${k}-${randomUUID().slice(0, 8)}`, renter, asset, k === 'byTimeout' ? -3 : 24])).rows[0].id;
      }
    }, 30000);

    const actor = (userId: string, isAdmin = false) => ({ userId, canManage: true, canRent: true, isAdmin });

    it('the renter cancels → the event says so, and only the machine\'s owner is notified', async () => {
      await rentals.cancel(tenant, actor(renter), K.byRenter, `f14-${randomUUID()}`, {});
      const n = await notifiedFor(K.byRenter);
      expect([n.payload.cancelledByRole, n.payload.cancelledByUserId, n.recipients]).toEqual(['renter', renter, [owner]]);
    });

    it('the owner cancels (with a reason) → only the renter is notified', async () => {
      await rentals.cancel(tenant, actor(owner), K.byOwner, `f14-${randomUUID()}`, { reason: 'The machine is in for repair' });
      const n = await notifiedFor(K.byOwner);
      expect([n.payload.cancelledByRole, n.payload.cancelledByUserId, n.recipients]).toEqual(['owner', owner, [renter]]);
    });

    it('an administrator who is neither party → both are notified', async () => {
      await rentals.cancel(tenant, actor(desk, true), K.byDesk, `f14-${randomUUID()}`, { reason: 'Desk cancelled: duplicate request' });
      const n = await notifiedFor(K.byDesk);
      expect([n.payload.cancelledByRole, n.payload.cancelledByUserId, n.recipients]).toEqual(['admin', desk, [renter, owner]]);
    });

    it('the confirm-timeout (the system) → both are notified; no money moved anywhere', async () => {
      await rentals.timeout(tenant, K.byTimeout);
      const n = await notifiedFor(K.byTimeout);
      expect([n.payload.cancelledByRole, n.payload.cancelledByUserId, n.payload.reason, n.recipients]).toEqual(['system', null, 'confirm_timeout', [renter, owner]]);
      expect(walletCalls).toEqual([]);
    });
  });

  // ---------------------------------------------------------------------------------------------------------------------------------
  // F13-5 — milestones, deduped on (batch, milestone)
  // ---------------------------------------------------------------------------------------------------------------------------------
  describe('F13-5 · expiry reminders are milestones, not a daily drip', () => {
    const tenant = randomUUID(); const owner = randomUUID(); const B: Record<string, string> = {};
    let clock: BatchExpiryAlertsClock; let s: ReturnType<typeof stack>;
    const NOW = new Date();
    const TODAY = istCalendarDay(NOW);
    const at = (days: number) => new Date(NOW.getTime() + days * 86_400_000);
    const reminders = async () => (await admin.query(
      `SELECT e.aggregate_id::text AS b, (e.payload->>'daysBefore')::int AS d FROM outbox_events e
        WHERE e.event_type = 'catalogue.batch_expiring' AND e.aggregate_id = ANY($1::uuid[]) ORDER BY e.id`, [Object.values(B)])).rows
      .map((r: { b: string; d: number }) => `${Object.keys(B).find((k) => B[k] === r.b)}@${r.d}`);
    const marks = async () => (await admin.query(
      `SELECT batch_id::text AS b, days_before AS d FROM batch_expiry_reminders WHERE tenant_id = $1 ORDER BY batch_id, days_before DESC`, [tenant])).rows.length;
    const tick = async (when: Date) => {
      await setFlag(BATCH_EXPIRY_ALERTS_FLAG, true);
      try { return await clock.tick(s.relay, when); } finally { await setFlag(BATCH_EXPIRY_ALERTS_FLAG, false); }
    };

    beforeAll(async () => {
      s = stack('Asia/Kolkata');
      const batchRepo = new ProductBatchRepository(s.replica as never);
      const batches = new ProductBatchService(s.uow, s.outbox, s.idem, s.metrics, s.audit, batchRepo, new ProductRepository(s.replica as never));
      clock = new BatchExpiryAlertsClock(cadenceOf('batch-expiry-alerts'), batchRepo, batches, s.flags);
      await makeTenant(admin, tenant, 'F14 batches'); await makeUser(admin, owner);
      const category = (await admin.query(`SELECT id FROM categories ORDER BY created_at, id LIMIT 1`)).rows[0].id;
      const product = (await admin.query(`INSERT INTO products (category_id, default_name, default_unit, is_active) VALUES ($1, 'F14 seed input', 'kg', true) RETURNING id`, [category])).rows[0].id;
      for (const [k, days] of [['d7', 7], ['d1', 1], ['d0', 0], ['d3', 3], ['past', -1], ['d14', 14]] as const) {
        B[k] = (await admin.query(
          `INSERT INTO product_batches (tenant_id, product_id, seller_user_id, batch_no, expiry_date, qty_received, qty_remaining, unit_code)
           VALUES ($1, $2, $3, $4, $5::date, 10, 5, 'kg') RETURNING id`, [tenant, product, owner, `F14-${k}-${randomUUID().slice(0, 6)}`, addDays(TODAY, days)])).rows[0].id;
      }
    }, 30000);

    it('today: exactly one reminder per batch on a milestone (7, 1, 0 days), naming its milestone; none for 3, 14 or -1 days', async () => {
      const r = await tick(NOW);
      expect([r.switchedOff, r.failed]).toEqual([false, 0]);
      expect((await reminders()).sort()).toEqual(['d0@0', 'd1@1', 'd7@7']);
      expect(await marks()).toBe(3);
    });

    it('a second tick the same day is a no-op: no outbox row, no marker', async () => {
      await tick(NOW); await tick(new Date(NOW.getTime() + 60_000));
      expect((await reminders()).sort()).toEqual(['d0@0', 'd1@1', 'd7@7']);
      expect(await marks()).toBe(3);
    });

    it('six days on, the 7-day batch reaches its 1-day milestone: ONE new reminder; the next day its day-0 (and the 14-day batch its 7-day); each exactly once', async () => {
      await tick(at(6)); await tick(at(6));
      expect((await reminders()).sort()).toEqual(['d0@0', 'd1@1', 'd7@1', 'd7@7']);
      await tick(at(7)); await tick(at(7));   // …and the 14-day batch reaches ITS 7-day milestone the same day
      expect((await reminders()).sort()).toEqual(['d0@0', 'd14@7', 'd1@1', 'd7@0', 'd7@1', 'd7@7']);
      expect(await marks()).toBe(6);
    });

    it('0271: the marker table is kv_app SELECT + INSERT only (never UPDATE / DELETE), nothing for kv_relay; RLS forced; kv_relay reads exactly plans (id, default_name)', async () => {
      const priv = (await admin.query(`
        SELECT (SELECT array_agg(p ORDER BY p) FROM unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE']) p WHERE has_table_privilege('kv_app', 'batch_expiry_reminders', p)) AS app,
               (SELECT array_agg(p ORDER BY p) FROM unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE']) p WHERE has_table_privilege('kv_relay', 'batch_expiry_reminders', p)) AS relay,
               (SELECT relforcerowsecurity FROM pg_class WHERE oid = 'batch_expiry_reminders'::regclass) AS forced,
               (SELECT string_agg(a.attname, ',' ORDER BY a.attname) FROM pg_attribute a WHERE a.attrelid = 'plans'::regclass AND a.attnum > 0 AND NOT a.attisdropped
                  AND has_column_privilege('kv_relay', 'plans', a.attname, 'SELECT')) AS plan_cols,
               has_table_privilege('kv_relay', 'plans', 'SELECT') AS plan_table`)).rows[0];
      expect(priv).toEqual({ app: ['INSERT', 'SELECT'], relay: null, forced: true, plan_cols: 'default_name,id', plan_table: false });
    });
  });
});
