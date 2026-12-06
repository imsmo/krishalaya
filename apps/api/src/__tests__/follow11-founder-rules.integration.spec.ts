// src/__tests__/follow11-founder-rules.integration.spec.ts · PC-56 FOLLOW-11 — THE RULES THE FOUNDER HANDED OVER, BUILT DARK, PROVEN LIVE.
//
// Over the database the harness builds from the real chain (migrations 0001–0269 + seeds), every flag as seeded (OFF), each one switched
// on ONLY inside this spec's own scratch data and switched back after:
//   R-1 membership_auto_lapse — the hourly clock ticks on a pool that LOGS IN AS kv_relay (the runner's role). OFF: no connection, no
//       query, nothing moves. ON: active → past_due the day after the period end (one `memberships.past_due`), still past_due on the last
//       grace day, expired on day 8 (one `memberships.expired`); a backlog row past its grace expires directly (one notice); a renewal in
//       grace returns the member to active; a cancelled, a deleted and a not-yet-due membership are untouched; THE WALLET IS NEVER CALLED.
//   R-2 notification_retention — db/scripts/archive-partitions.js, run for real as the owner: OFF lists and drops nothing even with
//       --apply; ON drops WHOLE monthly partitions older than --retain-months, never the current or the previous month.
//   R-3 settlement_cycles (per tenant; MONEY-ADJACENT, documents only) — OFF: the console's acts answer SETTLEMENT_CYCLES_OFF and the
//       nightly kv_relay job statements the tenant as before. ON: the nightly job skips the tenant and the cycle close statements it; a
//       line is never in two statements; a failed pass leaves the cycle `closing` with last_generation_error + a time, and a return to
//       approval (reason, audited) followed by a different person's re-approval finishes it.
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
import { cadenceOf } from '../core/jobs/clock-cadence';
import { MembershipTierRepository } from '../modules/memberships/repositories/membership-tier.repository';
import { UserMembershipRepository } from '../modules/memberships/repositories/user-membership.repository';
import { MembershipTierService } from '../modules/memberships/services/membership-tier.service';
import { UserMembershipService } from '../modules/memberships/services/user-membership.service';
import { MembershipLapseClock, MEMBERSHIP_AUTO_LAPSE_FLAG } from '../modules/memberships/jobs/membership-renewals.job';
import { addDaysIso } from '../modules/memberships/domain/user-membership.state';
import { SettlementLineRepository } from '../modules/payments/repositories/settlement-line.repository';
import { SettlementStatementRepository } from '../modules/payments/repositories/settlement-statement.repository';
import { TradeInvoiceRepository } from '../modules/payments/repositories/trade-invoice.repository';
import { SettlementCycleRepository } from '../modules/payments/repositories/settlement-cycle.repository';
import { DocumentPdfService } from '../modules/payments/services/document-pdf.service';
import { SettlementStatementService } from '../modules/payments/services/settlement-statement.service';
import { SettlementCycleService, SettlementCycleServiceError, SETTLEMENT_CYCLES_FLAG } from '../modules/payments/services/settlement-cycle.service';
import { SettlementStatementsJob } from '../modules/payments/jobs/settlement-statements.job';

const APP_URL = process.env.DATABASE_URL;
const ADMIN_URL = process.env.DATABASE_ADMIN_URL;
const run = APP_URL && ADMIN_URL ? describe : describe.skip;
const REPO = resolve(__dirname, '../../../..');
/** A random value made at run time for a setting AppConfig requires, and for the scratch kv_relay login (nothing real is signed with it). */
const fresh = () => randomBytes(24).toString('hex');
const NOTIFICATION_RETENTION_FLAG = 'notification_retention';

run('PC-56 FOLLOW-11 · the founder\'s rules, dark: OFF does nothing; ON does exactly the rule (integration, kv_relay login, real script)', () => {
  let admin: Pool; let relay: Pool; let pools: PgPoolProvider; let cache: InMemoryCacheService; let flags: FlagsService;
  let lapseClock: MembershipLapseClock; let memberships: UserMembershipService;
  let statements: SettlementStatementService; let cycles: SettlementCycleService; let lineRepo: SettlementLineRepository;
  const walletCalls: string[] = [];
  let flagsBefore: Array<{ key: string; is_enabled: boolean; rollout_pct: number; rules: unknown }> = [];
  let tiersSvc: MembershipTierService;
  const mTenant = randomUUID(); const tOff = randomUUID(); const tOn = randomUUID(); const tFail = randomUUID();

  let relayConnects = 0;
  const countingRelay = () => ({ connect: async () => { relayConnects += 1; return relay.connect(); } }) as unknown as Pool;
  const clearFlagCache = async (key: string) => { for (const k of [`flag:${key}`, `flagstale:${key}`]) await cache.del(k); };
  /** A platform flag: ON = enabled at 100 % with no rules (the only shape the clock / script read as ON). */
  const setPlatformFlag = async (key: string, on: boolean) => {
    await admin.query(`UPDATE feature_flags SET is_enabled = $2, rollout_pct = 100, rules = '{}'::jsonb WHERE key = $1`, [key, on]);
    await clearFlagCache(key);
  };
  /** The per-tenant flag: ON for exactly the named tenants (allow-list, rollout 0) — every other tenant reads OFF. */
  const setCyclesFor = async (tenantIds: string[]) => {
    await admin.query(`UPDATE feature_flags SET is_enabled = $2, rollout_pct = 0, rules = $3::jsonb WHERE key = $1`,
      [SETTLEMENT_CYCLES_FLAG, tenantIds.length > 0, JSON.stringify(tenantIds.length ? { tenant_ids: tenantIds } : {})]);
    await clearFlagCache(SETTLEMENT_CYCLES_FLAG);
  };
  const eventsOf = async (ids: string[], type: string) => (await admin.query(
    `SELECT aggregate_id::text AS id, count(*)::int AS n FROM outbox_events WHERE aggregate_id = ANY($1::uuid[]) AND event_type = $2 GROUP BY 1`, [ids, type])).rows
    .reduce((m: Record<string, number>, r: { id: string; n: number }) => ({ ...m, [r.id]: r.n }), {});

  const config = () => new AppConfig({ NODE_ENV: 'test', DATABASE_URL: APP_URL, JWT_ACCESS_SECRET: fresh(), AUTH_HASH_PEPPER: fresh(), SHARD_COUNT: '1' });

  beforeAll(async () => {
    admin = new Pool({ connectionString: ADMIN_URL });
    flagsBefore = (await admin.query(`SELECT key, is_enabled, rollout_pct, rules FROM feature_flags WHERE key = ANY($1::text[]) ORDER BY key`,
      [[MEMBERSHIP_AUTO_LAPSE_FLAG, NOTIFICATION_RETENTION_FLAG, SETTLEMENT_CYCLES_FLAG]])).rows;
    const relayPassword = fresh();   // hex only: safe inside the literal below
    await admin.query(`ALTER ROLE kv_relay WITH LOGIN PASSWORD '${relayPassword}'`);
    const u = new URL(APP_URL as string); u.username = 'kv_relay'; u.password = relayPassword;
    relay = new Pool({ connectionString: u.toString(), max: 2, application_name: 'follow11-relay' });

    const cfg = config();
    pools = new PgPoolProvider(cfg);
    const shards = new ShardRouter(cfg);
    const uow = new PgUnitOfWork(pools, shards);
    const replica = new PgReadReplicaProvider(pools, shards);
    const outbox = new PgOutboxWriter(); const idem = new PgIdempotencyService(pools); const metrics = new PromMetrics(); const audit = new AuditWriter(pools);
    cache = new InMemoryCacheService();
    flags = new FlagsService(pools, cache);

    // R-1 — THE WALLET IS A TRIPWIRE: lapsing moves no money, and a free-tier renewal charges nothing; any call is recorded and refused
    const wallet = new Proxy({}, { get: (_t, p) => (...args: unknown[]) => { walletCalls.push(String(p)); void args; throw new Error('FOLLOW-11: no money may move'); } });
    const tierRepo = new MembershipTierRepository(replica as never);
    const membershipRepo = new UserMembershipRepository(replica as never);
    tiersSvc = new MembershipTierService(uow, outbox, idem, metrics, audit, tierRepo);
    memberships = new UserMembershipService(uow, outbox, idem, metrics, wallet as never, audit, tierRepo, membershipRepo);
    lapseClock = new MembershipLapseClock(cadenceOf('membership-lapse'), membershipRepo, memberships, flags);

    // R-3 — the statement service exactly as billing-documents builds it (document_pdfs OFF ⇒ no PDF store is contacted)
    lineRepo = new SettlementLineRepository();
    const stmtRepo = new SettlementStatementRepository(replica as never);
    const docPdf = new DocumentPdfService(uow, metrics, flags, null as never, stmtRepo, new TradeInvoiceRepository(replica as never), new TranslationService(), null as never);
    statements = new SettlementStatementService(uow, metrics, audit, lineRepo, stmtRepo, docPdf);
    cycles = new SettlementCycleService(uow, metrics, audit, new SettlementCycleRepository(replica as never), statements, flags);

    for (const k of [MEMBERSHIP_AUTO_LAPSE_FLAG, NOTIFICATION_RETENTION_FLAG]) await setPlatformFlag(k, false);   // as seeded
    await setCyclesFor([]);
  }, 30000);

  afterAll(async () => {
    for (const f of flagsBefore) {
      await admin?.query(`UPDATE feature_flags SET is_enabled = $2, rollout_pct = $3, rules = $4::jsonb WHERE key = $1`,
        [f.key, f.is_enabled, f.rollout_pct, JSON.stringify(f.rules)]).catch(() => undefined);
    }
    await admin?.query(`UPDATE outbox_events SET status='published', published_at=now() WHERE status='pending' AND tenant_id = ANY($1::uuid[])`,
      [[mTenant, tOff, tOn, tFail]]).catch(() => undefined);
    await relay?.end(); await pools?.onModuleDestroy(); await admin?.end();
  });

  it('the flags are seeded OFF, and the clock\'s pool logs in as kv_relay', async () => {
    expect(flagsBefore.map((f) => [f.key, f.is_enabled])).toEqual([
      ['membership_auto_lapse', false], ['notification_retention', false], ['settlement_cycles', false]]);
    expect((await relay.query(`SELECT current_user AS u`)).rows[0].u).toBe('kv_relay');
  });

  /* ------------------------------------------------------------------------------------------------------------------------------
   * R-1 · membership_auto_lapse
   * ---------------------------------------------------------------------------------------------------------------------------- */
  describe('R-1 · membership lapse (FOLLOW-7 S-4)', () => {
    const now = new Date();
    const today = now.toISOString().slice(0, 10);
    const at = (iso: string) => new Date(`${iso}T06:00:00.000Z`);
    const M: Record<string, string> = {};
    const U: Record<string, string> = {};
    const endA = addDaysIso(today, -1);   // ended yesterday → past_due today
    const statusOf = async (k: string) => (await admin.query(`SELECT status, current_period_end::text AS e FROM user_memberships WHERE id = $1`, [M[k]])).rows[0] as { status: string; e: string };

    beforeAll(async () => {
      await makeTenant(admin, mTenant, 'FOLLOW-11 R-1');
      const manager = await makeUser(admin, randomUUID());
      const tier = await tiersSvc.create(mTenant, { userId: manager, canManage: true } as never, `idem-${randomUUID()}`,
        { code: 'free_f11', defaultName: 'Free', monthlyFeeMinor: '0' } as never);
      const add = async (k: string, status: string, end: string, deleted = false) => {
        U[k] = await makeUser(admin, randomUUID());
        M[k] = (await admin.query(
          `INSERT INTO user_memberships (tenant_id, user_id, tier_id, status, billing_cycle, current_period_end, deleted_at)
           VALUES ($1, $2, $3, $4, 'monthly', $5::date, CASE WHEN $6 THEN now() END) RETURNING id`,
          [mTenant, U[k], (tier as { id: string }).id, status, end, deleted])).rows[0].id;
      };
      await add('endedYesterday', 'active', endA);
      await add('backlog', 'active', addDaysIso(today, -30));         // past its grace, never seen by a clock: expires directly
      await add('renewsInGrace', 'active', addDaysIso(today, -2));
      await add('notDue', 'active', addDaysIso(today, 40));
      await add('cancelled', 'cancelled', addDaysIso(today, -30));
      await add('deleted', 'active', addDaysIso(today, -30), true);
    });

    it('OFF (as seeded): the clock opens no kv_relay connection — no query at all — and no membership moves', async () => {
      relayConnects = 0;
      expect(await lapseClock.tick(countingRelay(), now)).toEqual({ switchedOff: true, pastDue: 0, lapsed: 0, unchanged: 0, failed: 0 });
      await lapseClock.run(countingRelay());   // the runner's entry point says the same
      expect(relayConnects).toBe(0);
      expect((await Promise.all(Object.keys(M).map(statusOf))).map((s) => s.status)).toEqual(['active', 'active', 'active', 'active', 'cancelled', 'active']);
      expect(await eventsOf(Object.values(M), 'memberships.past_due')).toEqual({});
      expect(await eventsOf(Object.values(M), 'memberships.expired')).toEqual({});
    });

    it('ON: the day after the period end → past_due (one notice, with the grace end); a backlog row → expired; the rest untouched', async () => {
      await setPlatformFlag(MEMBERSHIP_AUTO_LAPSE_FLAG, true);
      relayConnects = 0;
      const r = await lapseClock.tick(countingRelay(), now);
      expect(relayConnects).toBe(1);   // ONE claim connection; the transitions run as kv_app
      expect(r.switchedOff).toBe(false);
      expect(r.failed).toBe(0);
      expect(r.pastDue).toBeGreaterThanOrEqual(2);
      expect(r.lapsed).toBeGreaterThanOrEqual(1);
      expect((await statusOf('endedYesterday')).status).toBe('past_due');
      expect((await statusOf('renewsInGrace')).status).toBe('past_due');
      expect((await statusOf('backlog')).status).toBe('expired');
      expect((await statusOf('notDue')).status).toBe('active');
      expect((await statusOf('cancelled')).status).toBe('cancelled');
      expect((await statusOf('deleted')).status).toBe('active');
      expect(await eventsOf(Object.values(M), 'memberships.past_due')).toEqual({ [M.endedYesterday]: 1, [M.renewsInGrace]: 1 });
      expect(await eventsOf(Object.values(M), 'memberships.expired')).toEqual({ [M.backlog]: 1 });
      const graceEnd = addDaysIso(endA, 7);
      const payload = (await admin.query(`SELECT payload FROM outbox_events WHERE aggregate_id = $1 AND event_type = 'memberships.past_due'`, [M.endedYesterday])).rows[0].payload;
      expect(payload).toMatchObject({ membershipId: M.endedYesterday, userId: U.endedYesterday, graceDays: 7,
        graceEndsOn: `${graceEnd.slice(8, 10)}/${graceEnd.slice(5, 7)}/${graceEnd.slice(0, 4)}` });
      expect((await admin.query(`SELECT payload FROM outbox_events WHERE aggregate_id = $1 AND event_type = 'memberships.expired'`, [M.backlog])).rows[0].payload)
        .toMatchObject({ membershipId: M.backlog, reason: 'grace_ended' });
    });

    it('ON, ticked again the same day: idempotent — no second move, no second notice', async () => {
      await lapseClock.tick(relay, now);
      expect(await eventsOf(Object.values(M), 'memberships.past_due')).toEqual({ [M.endedYesterday]: 1, [M.renewsInGrace]: 1 });
      expect(await eventsOf(Object.values(M), 'memberships.expired')).toEqual({ [M.backlog]: 1 });
    });

    it('a renewal during grace returns the member to active, with a new period end, and charges nothing', async () => {
      await memberships.renew(mTenant, U.renewsInGrace, M.renewsInGrace);
      const after = await statusOf('renewsInGrace');
      expect(after.status).toBe('active');
      expect(after.e > today).toBe(true);
      expect(await eventsOf([M.renewsInGrace], 'memberships.renewed')).toEqual({ [M.renewsInGrace]: 1 });
      expect(walletCalls).toEqual([]);   // a free tier: the renewal charged nothing
    });

    it('the last grace day (period end + 7) is still past_due; day 8 lapses it — ONE `memberships.expired`', async () => {
      await lapseClock.tick(relay, at(addDaysIso(endA, 7)));
      expect((await statusOf('endedYesterday')).status).toBe('past_due');
      expect(await eventsOf([M.endedYesterday], 'memberships.expired')).toEqual({});
      await lapseClock.tick(relay, at(addDaysIso(endA, 8)));
      expect((await statusOf('endedYesterday')).status).toBe('expired');
      await lapseClock.tick(relay, at(addDaysIso(endA, 9)));
      expect(await eventsOf([M.endedYesterday], 'memberships.expired')).toEqual({ [M.endedYesterday]: 1 });
      expect(await eventsOf([M.endedYesterday], 'memberships.past_due')).toEqual({ [M.endedYesterday]: 1 });
      expect((await statusOf('notDue')).status).toBe('active');
      // the member who renewed in grace: its old grace ended (period end + 7 = today + 5) and the clock still leaves it alone
      expect((await statusOf('renewsInGrace')).status).toBe('active');
      expect(await eventsOf([M.renewsInGrace], 'memberships.expired')).toEqual({});
      expect(walletCalls).toEqual([]);   // the clock never touches money
    });

    it('both notices have a servable approved template in en / hi / gu (push + in-app)', async () => {
      const rows = (await admin.query(
        `SELECT t.event_code, t.channel, t.language_code FROM notification_templates t
           JOIN notification_template_versions v ON v.id = t.serving_version_id AND v.lifecycle = 'approved'
          WHERE t.event_code IN ('membership.past_due', 'membership.lapsed') AND t.tenant_id IS NULL AND t.is_active
          ORDER BY 1, 2, 3`)).rows.map((r: { event_code: string; channel: string; language_code: string }) => `${r.event_code}/${r.channel}/${r.language_code}`);
      expect(rows).toEqual(['inapp', 'push'].flatMap((c) => ['en', 'gu', 'hi'].map((l) => `membership.lapsed/${c}/${l}`))
        .concat(['inapp', 'push'].flatMap((c) => ['en', 'gu', 'hi'].map((l) => `membership.past_due/${c}/${l}`))));
    });

    it('OFF again: the clock stands down at once', async () => {
      await setPlatformFlag(MEMBERSHIP_AUTO_LAPSE_FLAG, false);
      relayConnects = 0;
      expect((await lapseClock.tick(countingRelay(), at(addDaysIso(today, 60)))).switchedOff).toBe(true);
      expect(relayConnects).toBe(0);
      expect((await statusOf('notDue')).status).toBe('active');
    });
  });

  /* ------------------------------------------------------------------------------------------------------------------------------
   * R-2 · notification_retention
   * ---------------------------------------------------------------------------------------------------------------------------- */
  describe('R-2 · notification retention by whole partitions (FOLLOW-6 N-3)', () => {
    const monthStart = (delta: number) => { const d = new Date(); const m = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + delta, 1)); return m.toISOString().slice(0, 10); };
    const nameOf = (delta: number) => { const s = monthStart(delta); return `notifications_${s.slice(0, 4)}_${s.slice(5, 7)}`; };
    const exists = async (delta: number) => (await admin.query(`SELECT to_regclass($1) IS NOT NULL AS e`, [`public.${nameOf(delta)}`])).rows[0].e as boolean;
    const archive = (extra: string[]) => {
      const out = execFileSync(process.execPath, [resolve(REPO, 'db/scripts/archive-partitions.js'), '--json', '--batch', '0', ...extra], {
        cwd: REPO, encoding: 'utf8', env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', USER: process.env.USER ?? '', ...(process.env.PGUSER ? { PGUSER: process.env.PGUSER } : {}),
          MIGRATION_DATABASE_URL: ADMIN_URL as string, LOG_FORMAT: 'json', LOG_LEVEL: 'warn' },
      });
      return (JSON.parse(out) as { notificationRetention: { status: string; retainMonths: number; candidates: string[]; dropped: string[]; protectedCold: string[] } }).notificationRetention;
    };

    beforeAll(async () => {
      // old months (−9 … −6) and the previous month (−1), as the owner; the current month onward exists already (ensure_partitions)
      for (const d of [-9, -8, -7, -6, -1, 0]) {
        await admin.query(`CREATE TABLE IF NOT EXISTS ${nameOf(d)} PARTITION OF notifications FOR VALUES FROM ('${monthStart(d)}') TO ('${monthStart(d + 1)}')`);
      }
    });

    it('OFF (as seeded): nothing is listed and nothing is dropped — even with --apply', async () => {
      expect(archive(['--apply', '--retain-months', '0'])).toEqual({ status: 'switched_off', retainMonths: 0, candidates: [], dropped: [], protectedCold: [] });
      expect(await Promise.all([-9, -8, -7, -6, -1, 0].map(exists))).toEqual([true, true, true, true, true, true]);
    });

    it('ON, dry run, --retain-months 6: lists exactly the months older than six (−9, −8, −7), drops nothing', async () => {
      await setPlatformFlag(NOTIFICATION_RETENTION_FLAG, true);
      const r = archive(['--retain-months', '6']);
      expect(r).toEqual({ status: 'dry_run', retainMonths: 6, candidates: [nameOf(-9), nameOf(-8), nameOf(-7)], dropped: [], protectedCold: [] });
      expect(await Promise.all([-9, -8, -7, -6].map(exists))).toEqual([true, true, true, true]);
    });

    it('ON, dry run, --retain-months 0: the previous month is refused by the guard (protected), the current month is never cold', () => {
      const r = archive(['--retain-months', '0']);
      expect(r.protectedCold).toEqual([nameOf(-1)]);
      expect(r.candidates).toEqual(expect.arrayContaining([nameOf(-9), nameOf(-8), nameOf(-7), nameOf(-6)]));
      expect(r.candidates).not.toContain(nameOf(-1));
      expect(r.candidates).not.toContain(nameOf(0));
      expect(r.dropped).toEqual([]);
    });

    it('ON, --apply, --retain-months 6: drops the three whole partitions; −6, the previous and the current month remain', async () => {
      const r = archive(['--apply', '--retain-months', '6']);
      expect(r.status).toBe('applied');
      expect(r.dropped).toEqual([nameOf(-9), nameOf(-8), nameOf(-7)]);
      expect(await Promise.all([-9, -8, -7, -6, -1, 0].map(exists))).toEqual([false, false, false, true, true, true]);
      expect((await admin.query(`SELECT to_regclass('public.notifications') IS NOT NULL AS e`)).rows[0].e).toBe(true);
      await setPlatformFlag(NOTIFICATION_RETENTION_FLAG, false);
    });
  });

  /* ------------------------------------------------------------------------------------------------------------------------------
   * R-3 · settlement_cycles (per tenant; documents only)
   * ---------------------------------------------------------------------------------------------------------------------------- */
  describe('R-3 · settlement statements by cycle — one owner per line', () => {
    const P = { start: '2026-01-01', end: '2026-01-15' };
    const FROM = '2026-01-01'; const TO = '2026-01-16';
    const S: Record<string, string> = {};
    const C: Record<string, string> = {};
    let maker = ''; let checker = '';
    // The job's own default actor ('system'). FINDING (FOLLOW-11, pre-existing, NOT changed here): SettlementStatementsCadenceJob passes
    // 'system-scheduled-job', which AuditWriter does not map to NULL (only 'system'), so every statement it attempts fails on
    // audit_log.actor_user_id (uuid) — the nightly cadence has never issued a statement. Reported to the lead; this spec proves the
    // never-both rule on the job itself with the callback the cadence job passes.
    const nightly = () => new SettlementStatementsJob(relay, lineRepo, statements, (t) => flags.isEnabled(SETTLEMENT_CYCLES_FLAG, { tenantId: t })).run(FROM, TO);
    const linesOf = async (tenant: string) => (await admin.query(
      `SELECT seller_user_id::text AS s, statement_id::text AS st FROM settlement_lines WHERE tenant_id = $1 ORDER BY seller_user_id, order_id`, [tenant])).rows as Array<{ s: string; st: string | null }>;
    const stmtCount = async (tenant: string) => (await admin.query(`SELECT count(*)::int AS n FROM settlement_statements WHERE tenant_id = $1`, [tenant])).rows[0].n as number;
    const cycleOf = async (k: string) => (await admin.query(
      `SELECT status, sellers_expected, statements_generated, last_generation_error, last_generation_error_at, requested_by::text AS requested_by
         FROM settlement_cycles WHERE id = $1`, [C[k]])).rows[0];
    const ledgerRows = async () => (await admin.query(`SELECT count(*)::int AS n FROM ledger_entries WHERE tenant_id = ANY($1::uuid[])`, [[tOff, tOn, tFail]])).rows[0].n as number;

    beforeAll(async () => {
      for (const [t, name] of [[tOff, 'F11 off'], [tOn, 'F11 on'], [tFail, 'F11 fail']] as const) await makeTenant(admin, t, name);
      maker = await makeUser(admin, randomUUID()); checker = await makeUser(admin, randomUUID());
      for (const k of ['off1', 'on1', 'on2', 'fail1', 'fail2']) S[k] = await makeUser(admin, randomUUID());
      const line = (tenant: string, seller: string, gross: number, day: string) => admin.query(
        `INSERT INTO settlement_lines (tenant_id, seller_user_id, order_id, gross_minor, net_minor, created_at) VALUES ($1, $2, $3, $4, $4, $5::timestamptz)`,
        [tenant, seller, randomUUID(), gross, `${day}T10:00:00Z`]);
      await line(tOff, S.off1, 40000, '2026-01-03'); await line(tOff, S.off1, 10000, '2026-01-09');
      await line(tOn, S.on1, 70000, '2026-01-04'); await line(tOn, S.on2, 30000, '2026-01-12');
      await line(tFail, S.fail1, 90000, '2026-01-05'); await line(tFail, S.fail2, 20000, '2026-01-14');
      for (const [k, t] of [['off', tOff], ['on', tOn], ['fail', tFail]] as const) {
        C[k] = (await admin.query(`INSERT INTO settlement_cycles (tenant_id, period_start, period_end, status) VALUES ($1, $2, $3, 'open') RETURNING id`, [t, P.start, P.end])).rows[0].id;
      }
    });

    it('OFF for a tenant: every console act refuses SETTLEMENT_CYCLES_OFF before touching the cycle', async () => {
      const off = { code: 'SETTLEMENT_CYCLES_OFF', httpStatus: 409 };
      await expect(cycles.requestClose(tOff, maker, C.off, null)).rejects.toMatchObject(off);
      await expect(cycles.decideClose(tOff, checker, C.off, { decision: 'approved' }, null)).rejects.toMatchObject(off);
      await expect(cycles.generatePass(tOff, checker, C.off, null)).rejects.toMatchObject(off);
      await expect(cycles.returnToApproval(tOff, maker, C.off, { reason: 'retry the approval after a failed pass' }, null)).rejects.toMatchObject(off);
      await expect(cycles.requestClose(tOn, maker, C.on, null)).rejects.toMatchObject(off);   // tOn is not switched on yet either
      expect((await cycleOf('off')).status).toBe('open');
    });

    it('NEVER BOTH: with cycles ON for two tenants, the nightly kv_relay job statements only the OFF tenant and skips the others', async () => {
      await setCyclesFor([tOn, tFail]);
      const r = await nightly();
      expect(r.skipped).toBeGreaterThanOrEqual(4);   // on1, on2, fail1, fail2
      expect((await linesOf(tOff)).every((l) => l.st !== null)).toBe(true);
      expect(await stmtCount(tOff)).toBe(1);
      expect((await linesOf(tOn)).every((l) => l.st === null)).toBe(true);
      expect((await linesOf(tFail)).every((l) => l.st === null)).toBe(true);
      expect(await stmtCount(tOn)).toBe(0); expect(await stmtCount(tFail)).toBe(0);
    });

    it('ON: open → pending_close → (a different person) closing → closed, one statement per seller, every line linked once', async () => {
      expect((await cycles.requestClose(tOn, maker, C.on, null)).status).toBe('pending_close');
      const approved = await cycles.decideClose(tOn, checker, C.on, { decision: 'approved' }, null);
      expect(approved.status).toBe('closing'); expect(approved.sellersExpected).toBe(2);
      const pass = await cycles.generatePass(tOn, checker, C.on, null);
      expect(pass).toMatchObject({ status: 'closed', generatedNow: 2, failed: 0, statementsGenerated: 2, lastGenerationError: null, lastGenerationErrorAt: null });
      expect(await stmtCount(tOn)).toBe(2);
      expect((await linesOf(tOn)).every((l) => l.st !== null)).toBe(true);
      expect((await admin.query(`SELECT count(*)::int AS n FROM settlement_statements WHERE tenant_id = $1 AND cycle_id = $2`, [tOn, C.on])).rows[0].n).toBe(2);
      // the nightly job again: still skips the tenant, and no line gains a second statement
      await nightly();
      expect(await stmtCount(tOn)).toBe(2);
      expect((await admin.query(`SELECT count(DISTINCT statement_id)::int AS n FROM settlement_lines WHERE tenant_id = $1`, [tOn])).rows[0].n).toBe(2);
    });

    it('a failed pass leaves the cycle `closing` with last_generation_error + a time; the nightly job still keeps off it', async () => {
      await cycles.requestClose(tFail, maker, C.fail, null);
      await cycles.decideClose(tFail, checker, C.fail, { decision: 'approved' }, null);
      const spy = jest.spyOn(statements, 'generate').mockRejectedValueOnce(new SettlementCycleServiceError('F11_INJECTED_FAILURE', 'injected by the spec', 500));
      try {
        const pass = await cycles.generatePass(tFail, checker, C.fail, null);
        expect(pass).toMatchObject({ status: 'closing', generatedNow: 1, failed: 1, statementsGenerated: 1 });
      } finally { spy.mockRestore(); }
      const c = await cycleOf('fail');
      expect(c.status).toBe('closing');
      expect(c.last_generation_error).toBe('1 of 2 seller statement(s) failed (first: F11_INJECTED_FAILURE)');
      expect(c.last_generation_error_at).toBeInstanceOf(Date);
      await nightly();
      expect((await linesOf(tFail)).filter((l) => l.st === null)).toHaveLength(1);   // the failed seller's line waits for the cycle
      expect(await stmtCount(tFail)).toBe(1);
    });

    it('return to approval: a reason is required (audited); the returner may not re-approve; a different person does, and the next pass closes it', async () => {
      await expect(cycles.returnToApproval(tFail, maker, C.fail, { reason: 'too short' }, null)).rejects.toMatchObject({ code: 'SETTLEMENT_CYCLE_NOTE_TOO_SHORT' });
      const back = await cycles.returnToApproval(tFail, maker, C.fail, { reason: 'one seller statement failed; retrying after the fix' }, null);
      expect(back.status).toBe('pending_close');
      expect((await cycleOf('fail')).requested_by).toBe(maker);
      expect((await admin.query(`SELECT count(*)::int AS n FROM audit_log WHERE entity_id = $1 AND action = 'settlement.cycle_returned_to_approval'`, [C.fail])).rows[0].n).toBe(1);
      await expect(cycles.decideClose(tFail, maker, C.fail, { decision: 'approved' }, null)).rejects.toMatchObject({ details: { code: 'SETTLEMENT_CYCLE_CHECKER_IS_REQUESTER' } });
      const again = await cycles.decideClose(tFail, checker, C.fail, { decision: 'approved' }, null);
      expect(again.sellersExpected).toBe(2);   // 1 still open + 1 already issued: `closed` still means every seller of the cycle
      const pass = await cycles.generatePass(tFail, checker, C.fail, null);
      expect(pass).toMatchObject({ status: 'closed', generatedNow: 1, failed: 0, statementsGenerated: 2, lastGenerationError: null, lastGenerationErrorAt: null });
      expect((await linesOf(tFail)).every((l) => l.st !== null)).toBe(true);
      expect(await stmtCount(tFail)).toBe(2);
    });

    it('documents only: no ledger row was written for any of the three tenants', async () => {
      expect(await ledgerRows()).toBe(0);
    });
  });
});
