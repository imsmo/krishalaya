// src/__tests__/follow13-loose-ends.integration.spec.ts · PC-56 FOLLOW-13 — LOOSE ENDS TIED, DARK, PROVEN LIVE.
//
// Over the database the harness builds from the real chain (migrations 0001–0270 + seeds), every flag as seeded (OFF), the new one switched
// on ONLY inside this spec and switched back after:
//   T-1 settlement_statements_nightly (MONEY-ADJACENT, documents only) — the nightly clock ticks on a pool that LOGS IN AS kv_relay (the
//       runner's role). OFF: no connection, no query, no statement, no audit row. ON: yesterday's lines become ONE statement per seller, each
//       with an audit row whose actor is NULL and role `system` (the old actor 'system-scheduled-job' made every one roll back); a tenant whose
//       settlement_cycles is ON is still skipped (never both); no ledger row is written. The read-only dry run
//       (db/scripts/report-settlement-statements-nightly.js), run for real, lists exactly that night and the older lines, and changes nothing.
//   T-2 kv_admin on payout_batches is the preflight record's three columns (plus SELECT), live.
//   T-3 every code the three dark clocks emit has a SERVABLE approved template in en / hi / gu, push and in-app.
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
import { PromMetrics } from '../core/observability/metrics.prom';
import { AuditWriter } from '../core/audit/audit.writer';
import { InMemoryCacheService } from '../core/cache/cache.service.in-memory';
import { FlagsService } from '../core/feature-flags/flags.service';
import { TranslationService } from '../core/i18n/translation.service';
import { SettlementLineRepository } from '../modules/payments/repositories/settlement-line.repository';
import { SettlementStatementRepository } from '../modules/payments/repositories/settlement-statement.repository';
import { TradeInvoiceRepository } from '../modules/payments/repositories/trade-invoice.repository';
import { DocumentPdfService } from '../modules/payments/services/document-pdf.service';
import { SettlementStatementService } from '../modules/payments/services/settlement-statement.service';
import { SETTLEMENT_CYCLES_FLAG } from '../modules/payments/services/settlement-cycle.service';
import { SettlementStatementsCadenceJob, SETTLEMENT_STATEMENTS_NIGHTLY_FLAG } from '../modules/payments/jobs/settlement-statements.cadence-job';

const APP_URL = process.env.DATABASE_URL;
const ADMIN_URL = process.env.DATABASE_ADMIN_URL;
const run = APP_URL && ADMIN_URL ? describe : describe.skip;
const REPO = resolve(__dirname, '../../../..');
/** A random value made at run time for a setting AppConfig requires, and for the scratch kv_relay login (nothing real is signed with it). */
const fresh = () => randomBytes(24).toString('hex');

run('PC-56 FOLLOW-13 · loose ends, dark: OFF does nothing; ON is honest (integration, kv_relay login, real script)', () => {
  let admin: Pool; let relay: Pool; let pools: PgPoolProvider; let cache: InMemoryCacheService; let flags: FlagsService;
  let nightly: SettlementStatementsCadenceJob;
  let flagsBefore: Array<{ key: string; is_enabled: boolean; rollout_pct: number; rules: unknown }> = [];
  const tA = randomUUID(); const tCycle = randomUUID();
  const S: Record<string, string> = {};
  // The night simulated: the clock running on 2025-03-11 (UTC) statements [2025-03-10, 2025-03-11) — a day no other spec writes lines on.
  const NOW = new Date('2025-03-11T02:30:00Z'); const AS_OF = '2025-03-11'; const DAY = '2025-03-10';

  let relayConnects = 0;
  const countingRelay = () => ({ connect: async () => { relayConnects += 1; return relay.connect(); } }) as unknown as Pool;
  const clearFlagCache = async (key: string) => { for (const k of [`flag:${key}`, `flagstale:${key}`]) await cache.del(k); };
  const setNightly = async (on: boolean) => {
    await admin.query(`UPDATE feature_flags SET is_enabled = $2, rollout_pct = 100, rules = '{}'::jsonb WHERE key = $1`, [SETTLEMENT_STATEMENTS_NIGHTLY_FLAG, on]);
    await clearFlagCache(SETTLEMENT_STATEMENTS_NIGHTLY_FLAG);
  };
  const setCyclesFor = async (tenantIds: string[]) => {
    await admin.query(`UPDATE feature_flags SET is_enabled = $2, rollout_pct = 0, rules = $3::jsonb WHERE key = $1`,
      [SETTLEMENT_CYCLES_FLAG, tenantIds.length > 0, JSON.stringify(tenantIds.length ? { tenant_ids: tenantIds } : {})]);
    await clearFlagCache(SETTLEMENT_CYCLES_FLAG);
  };
  const stmtCount = async (tenant: string) => (await admin.query(`SELECT count(*)::int AS n FROM settlement_statements WHERE tenant_id = $1`, [tenant])).rows[0].n as number;
  const openLines = async (tenant: string) => (await admin.query(`SELECT count(*)::int AS n FROM settlement_lines WHERE tenant_id = $1 AND statement_id IS NULL`, [tenant])).rows[0].n as number;
  const audits = async (tenant: string) => (await admin.query(
    `SELECT actor_user_id, actor_role, entity_id::text AS e FROM audit_log WHERE tenant_id = $1 AND action = 'settlement.statement_generated' ORDER BY created_at`, [tenant])).rows;
  const dryRun = () => JSON.parse(execFileSync(process.execPath, [resolve(REPO, 'db/scripts/report-settlement-statements-nightly.js'), '--json', '--as-of', AS_OF], {
    cwd: REPO, encoding: 'utf8', env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', USER: process.env.USER ?? '', ...(process.env.PGUSER ? { PGUSER: process.env.PGUSER } : {}),
      MIGRATION_DATABASE_URL: ADMIN_URL as string, LOG_FORMAT: 'json' },
  })) as { window: { from: string; to: string }; seesEveryTenant: boolean; night: Array<Record<string, unknown>>; neverPickedUp: Array<Record<string, unknown>> };

  beforeAll(async () => {
    admin = new Pool({ connectionString: ADMIN_URL });
    flagsBefore = (await admin.query(`SELECT key, is_enabled, rollout_pct, rules FROM feature_flags WHERE key = ANY($1::text[]) ORDER BY key`,
      [[SETTLEMENT_STATEMENTS_NIGHTLY_FLAG, SETTLEMENT_CYCLES_FLAG, 'batch_expiry_alerts', 'equipment_booking_timeout']])).rows;
    const relayPassword = fresh();   // hex only: safe inside the literal below
    await admin.query(`ALTER ROLE kv_relay WITH LOGIN PASSWORD '${relayPassword}'`);
    const u = new URL(APP_URL as string); u.username = 'kv_relay'; u.password = relayPassword;
    relay = new Pool({ connectionString: u.toString(), max: 2, application_name: 'follow13-relay' });

    const cfg = new AppConfig({ NODE_ENV: 'test', DATABASE_URL: APP_URL, JWT_ACCESS_SECRET: fresh(), AUTH_HASH_PEPPER: fresh(), SHARD_COUNT: '1' });
    pools = new PgPoolProvider(cfg);
    const shards = new ShardRouter(cfg);
    const uow = new PgUnitOfWork(pools, shards);
    const replica = new PgReadReplicaProvider(pools, shards);
    const metrics = new PromMetrics(); const audit = new AuditWriter(pools);
    cache = new InMemoryCacheService();
    flags = new FlagsService(pools, cache);
    // the statement service exactly as billing-documents builds it (document_pdfs OFF ⇒ no PDF store is contacted)
    const lineRepo = new SettlementLineRepository();
    const stmtRepo = new SettlementStatementRepository(replica as never);
    const docPdf = new DocumentPdfService(uow, metrics, flags, null as never, stmtRepo, new TradeInvoiceRepository(replica as never), new TranslationService(), null as never);
    const statements = new SettlementStatementService(uow, metrics, audit, lineRepo, stmtRepo, docPdf);
    nightly = new SettlementStatementsCadenceJob(86_400_000, lineRepo, statements, flags);

    for (const [t, name] of [[tA, 'F13 nightly'], [tCycle, 'F13 cycle-owned']] as const) await makeTenant(admin, t, name);
    for (const k of ['a1', 'a2', 'c1']) S[k] = await makeUser(admin, randomUUID());
    const line = (tenant: string, seller: string, gross: number, at: string) => admin.query(
      `INSERT INTO settlement_lines (tenant_id, seller_user_id, order_id, gross_minor, net_minor, created_at) VALUES ($1, $2, $3, $4, $4, $5::timestamptz)`,
      [tenant, seller, randomUUID(), gross, at]);
    // Mid-day times on purpose: the job's window is `$1::timestamptz` on a bare date, so its edges are midnight in the DATABASE SESSION's
    // TimeZone, not UTC (a pre-existing property, FOLLOW-13 finding F13-1). 08:00–12:00Z is inside the same calendar day from UTC-6 to UTC+11.
    await line(tA, S.a1, 40000, `${DAY}T08:00:00Z`); await line(tA, S.a1, 10000, `${DAY}T11:00:00Z`);
    await line(tA, S.a2, 7000, `${DAY}T09:30:00Z`);
    await line(tA, S.a2, 3000, '2025-03-01T10:00:00Z');   // older than the window: the nightly job never reads it
    await line(tCycle, S.c1, 90000, `${DAY}T12:00:00Z`);
    await setNightly(false); await setCyclesFor([]);
  }, 30000);

  afterAll(async () => {
    for (const f of flagsBefore) {
      await admin?.query(`UPDATE feature_flags SET is_enabled = $2, rollout_pct = $3, rules = $4::jsonb WHERE key = $1`,
        [f.key, f.is_enabled, f.rollout_pct, JSON.stringify(f.rules)]).catch(() => undefined);
    }
    await relay?.end(); await pools?.onModuleDestroy(); await admin?.end();
  });

  it('the flags are seeded OFF, and the clock\'s pool logs in as kv_relay', async () => {
    expect(flagsBefore.map((f) => [f.key, f.is_enabled, f.rollout_pct, f.rules])).toEqual([
      ['batch_expiry_alerts', false, 100, {}], ['equipment_booking_timeout', false, 100, {}],
      ['settlement_cycles', false, expect.any(Number), expect.anything()], ['settlement_statements_nightly', false, 100, {}]]);
    expect((await relay.query(`SELECT current_user AS u`)).rows[0].u).toBe('kv_relay');
  });

  describe('T-1 · settlement_statements_nightly', () => {
    it('OFF (as seeded): the clock opens no kv_relay connection — no query at all — no statement, no audit row', async () => {
      relayConnects = 0;
      const r = await nightly.tick(countingRelay(), NOW);
      expect(r).toEqual({ switchedOff: true, from: DAY, to: AS_OF, generated: 0, skipped: 0, failed: 0 });
      expect(relayConnects).toBe(0);
      expect([await stmtCount(tA), await stmtCount(tCycle), await openLines(tA), await openLines(tCycle)]).toEqual([0, 0, 4, 1]);
      expect(await audits(tA)).toEqual([]);
    });

    it('the dry run (real script, read-only) lists the night: tA\'s two sellers to statement, the cycle-owned tenant to skip, the older line; nothing changes', async () => {
      await setCyclesFor([tCycle]);
      const r = dryRun();
      expect(r.window).toEqual({ from: DAY, to: AS_OF });
      expect(r.seesEveryTenant).toBe(true);
      const mine = r.night.filter((x) => ([tA, tCycle] as string[]).includes(x.tenant_id as string)).map((x) => [x.tenant_id, x.seller_user_id, x.lines, x.gross_minor, x.action]);
      expect(mine).toEqual(expect.arrayContaining([
        [tA, S.a1, 2, '50000', 'statement'], [tA, S.a2, 1, '7000', 'statement'], [tCycle, S.c1, 1, '90000', 'skip: settlement_cycles ON']]));
      expect(mine).toHaveLength(3);
      expect(r.neverPickedUp.find((x) => x.tenant_id === tA)).toEqual({ tenant_id: tA, lines: 1, sellers: 1, oldest_line_day: '2025-03-01' });
      expect([await stmtCount(tA), await openLines(tA), await openLines(tCycle)]).toEqual([0, 4, 1]);
    });

    it('ON: one statement per seller for yesterday, each audited with actor NULL / role system; the cycle-owned tenant is skipped; the older line stays open', async () => {
      await setNightly(true);
      relayConnects = 0;
      const r = await nightly.tick(countingRelay(), NOW);
      expect(r.switchedOff).toBe(false);
      expect(relayConnects).toBe(1);
      expect(r.failed).toBe(0);
      expect(r.generated).toBeGreaterThanOrEqual(2);
      expect(r.skipped).toBeGreaterThanOrEqual(1);
      expect(await stmtCount(tA)).toBe(2);
      expect(await openLines(tA)).toBe(1);   // only the 2025-03-01 line
      const a = await audits(tA);
      expect(a).toHaveLength(2);
      for (const row of a) expect([row.actor_user_id, row.actor_role]).toEqual([null, 'system']);
      expect([await stmtCount(tCycle), await openLines(tCycle)]).toEqual([0, 1]);   // never both
      expect((await admin.query(`SELECT count(*)::int AS n FROM ledger_entries WHERE tenant_id = ANY($1::uuid[])`, [[tA, tCycle]])).rows[0].n).toBe(0);
    });

    it('ON, ticked again the same night: idempotent — no second statement, no second audit row', async () => {
      const r = await nightly.tick(countingRelay(), NOW);
      expect(r.failed).toBe(0);
      expect([await stmtCount(tA), (await audits(tA)).length]).toEqual([2, 2]);
    });

    it('OFF again: the clock stands down at once', async () => {
      await setNightly(false);
      relayConnects = 0;
      expect((await nightly.tick(countingRelay(), NOW)).switchedOff).toBe(true);
      expect(relayConnects).toBe(0);
    });
  });

  describe('T-2 · kv_admin on payout_batches (0270, F12-2)', () => {
    it('exactly SELECT and UPDATE (preflight, preflight_at, updated_at) — nothing else, no table-wide write', async () => {
      const r = (await admin.query(`
        SELECT (SELECT COALESCE(string_agg(a.attname, ',' ORDER BY a.attname), '') FROM pg_attribute a
                 WHERE a.attrelid = 'payout_batches'::regclass AND a.attnum > 0 AND NOT a.attisdropped AND has_column_privilege('kv_admin', 'payout_batches', a.attname, 'UPDATE')) AS upd,
               has_any_column_privilege('kv_admin', 'payout_batches', 'INSERT') AS ins, has_table_privilege('kv_admin', 'payout_batches', 'SELECT') AS sel,
               has_table_privilege('kv_admin', 'payout_batches', 'UPDATE') AS upd_all, has_table_privilege('kv_admin', 'payout_batches', 'DELETE') AS del`)).rows[0];
      expect(r).toEqual({ upd: 'preflight,preflight_at,updated_at', ins: false, sel: true, upd_all: false, del: false });
    });
  });

  describe('T-3 · the three dark clocks\' notices are servable in en / hi / gu', () => {
    it('catalogue.batch_expiring, equipment.booking_cancelled, membership.past_due, membership.lapsed: push + in-app × en / hi / gu, each with an approved serving version', async () => {
      // PC-56 FOLLOW-14 F13-3: + the plan_downgrade_apply worker clock's notice
      // PC-56 FOLLOW-22 N-1: + the payout owner notice (0277)
      // PC-56 FOLLOW-25 C-2: + the two payout-batch clocks' notices (0274 / 0275; the expiry's words moved by 0280)
      const codes = ['catalogue.batch_expiring', 'equipment.booking_cancelled', 'membership.lapsed', 'membership.past_due', 'payout.batch_expired',
        'payout.batch_items_released', 'payout.owner_replan', 'tenant.plan_change_applied'];
      const rows = (await admin.query(
        `SELECT t.event_code, t.channel, t.language_code FROM notification_templates t
           JOIN notification_template_versions v ON v.id = t.serving_version_id AND v.lifecycle = 'approved'
          WHERE t.event_code = ANY($1::text[]) AND t.tenant_id IS NULL AND t.is_active AND t.deleted_at IS NULL
          ORDER BY 1, 2, 3`, [codes])).rows.map((r: { event_code: string; channel: string; language_code: string }) => `${r.event_code}/${r.channel}/${r.language_code}`);
      expect(rows).toEqual(codes.flatMap((c) => ['inapp', 'push'].flatMap((ch) => ['en', 'gu', 'hi'].map((l) => `${c}/${ch}/${l}`))));
      expect((await admin.query(`SELECT count(*)::int AS n FROM notification_events WHERE code = ANY($1::text[])`, [codes])).rows[0].n).toBe(8);
      // every variable the copy uses is declared (the authoring gate's list)
      const vars = (await admin.query(`SELECT event_code || '.' || name AS v FROM notification_event_variables WHERE event_code = ANY($1::text[]) ORDER BY 1`,
        [codes.slice(0, 2)])).rows.map((r: { v: string }) => r.v);
      expect(vars).toEqual(['catalogue.batch_expiring.batchNo', 'catalogue.batch_expiring.expiresOn', 'equipment.booking_cancelled.bookingNo']);
    });
  });
});
