// apps/api/src/__tests__/follow4-t1-tenant-reads.integration.spec.ts · PC-56 FOLLOW-4 T-1 — LIVE proof as kv_app (real Postgres,
// FORCE RLS). The reads FOLLOW-3's tenant-guard caught on a raw pool now run through replica.forTenant(tenantId) and see the tenant's
// rows — and only the tenant's:
//   A  plan-usage (W118 meters, member-seat pre-check, W115 plan cards) — every read; the service's overview and memberSeatState.
//   B  settlement-cycle's SIX reads that only show (live, recent, listStatements, statementCounts, commissionChargedTo,
//      orgMonthMovements) — including W147's console after a period rolls over, which used to fail on uq_settlement_cycle_live.
// NOT HERE, ON PURPOSE: settlement-cycle's getById / sellersInPeriod. They were STOPPED by the brief's money rule (fixing them starts
// issuing settlement statements) and the brief asks that their 0-row behaviour NOT be pinned by a test (survey_follow4.md §1).
import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { makeTenant, makeUser } from '../../test/helpers/fixtures';
import { AppConfig } from '../core/config/app-config';
import { PgPoolProvider } from '../core/database/pg-pool.provider';
import { ShardRouter } from '../core/sharding/shard-router';
import { PgUnitOfWork } from '../core/database/unit-of-work.pg';
import { PgReadReplicaProvider } from '../core/database/read-replica.pg';
import { PlanUsageRepository } from '../modules/tenancy/repositories/plan-usage.repository';
import { PlanUsageService } from '../modules/tenancy/services/plan-usage.service';
import { SettlementCycleRepository } from '../modules/payments/repositories/settlement-cycle.repository';
import { SettlementCycleService } from '../modules/payments/services/settlement-cycle.service';

const APP_URL = process.env.DATABASE_URL;
const ADMIN_URL = process.env.DATABASE_ADMIN_URL;
const run = APP_URL && ADMIN_URL ? describe : describe.skip;

const MEMBER_SQL = `SELECT count(DISTINCT utr.user_id)::text AS n FROM user_tenant_roles utr
                     WHERE utr.tenant_id = $1 AND utr.deleted_at IS NULL AND utr.is_active = true`;

run('PC-56 FOLLOW-4 T-1 · tenant reads moved off the raw pool (integration, kv_app + FORCE RLS)', () => {
  let admin: Pool; let pools: PgPoolProvider; let replica: PgReadReplicaProvider;
  let usageRepo: PlanUsageRepository; let usage: PlanUsageService; let cycles: SettlementCycleRepository; let cycleSvc: SettlementCycleService;
  const T = randomUUID(); const T2 = randomUUID();
  let planId: string;

  const role = (u: string, t: string, code: string) => admin.query(
    `INSERT INTO user_tenant_roles (user_id, tenant_id, role_id, is_active, approved_at) SELECT $1, $2, id, true, now() FROM roles WHERE code = $3`, [u, t, code]);

  beforeAll(async () => {
    admin = new Pool({ connectionString: ADMIN_URL });
    const config = new AppConfig({ NODE_ENV: 'test', DATABASE_URL: APP_URL, JWT_ACCESS_SECRET: 'itest-secret-itest-secret-itest-32', AUTH_HASH_PEPPER: 'itest-pepper-itest-pepper-32x!!', SHARD_COUNT: '1' } as never);
    pools = new PgPoolProvider(config);
    const shards = new ShardRouter(config);
    replica = new PgReadReplicaProvider(pools, shards);
    usageRepo = new PlanUsageRepository(replica);
    const flags = { isEnabled: async () => false } as never;   // plan_limit_enforcement stays OFF (Law 10); nothing is switched on
    usage = new PlanUsageService(new PgUnitOfWork(pools, shards), usageRepo, flags);
    cycles = new SettlementCycleRepository(replica);   // FOLLOW-11 R-3: no raw pool left in this repository
    // ensureLive touches only the UoW and the repository; the rest are never called on that path.
    cycleSvc = new SettlementCycleService(new PgUnitOfWork(pools, shards), { inc: () => undefined } as never, {} as never, cycles, {} as never, {} as never);

    // The premise: the api's pool logs in as kv_app, which does NOT bypass RLS — otherwise none of this would prove anything.
    const who = (await pools.replica(0).query(`SELECT current_user AS u, (SELECT rolbypassrls FROM pg_roles WHERE rolname = current_user) AS b`)).rows[0];
    expect(who).toEqual({ u: 'kv_app', b: false });

    await makeTenant(admin, T, 'Anand FPO'); await makeTenant(admin, T2, 'Other FPO');
    // A PRIVATE plan of this spec's own (not public, so W115's cards and every other spec's seeded plans are untouched).
    planId = (await admin.query(
      `INSERT INTO plans (code, default_name, country_code, currency_code, monthly_price_minor, annual_price_minor, is_public, is_active)
       VALUES ($1, 'Follow4 Test Plan', 'IN', 'INR', 0, 0, false, true) RETURNING id`, [`f4t1_${randomUUID().slice(0, 8)}`])).rows[0].id;
    await admin.query(`INSERT INTO plan_limits (plan_id, limit_code, limit_value) VALUES ($1, 'max_farmers', 5000)`, [planId]);
    for (const t of [T, T2]) {
      await admin.query(
        `INSERT INTO subscriptions (tenant_id, plan_id, status, billing_cycle, price_minor, currency_code, current_period_start, current_period_end)
         VALUES ($1, $2, 'active', 'monthly', 0, 'INR', date_trunc('month', now())::date, (date_trunc('month', now()) + interval '1 month - 1 day')::date)`, [t, planId]);
    }
    // T: 3 people — two farmers and one staff seat holder (who also farms: still ONE member, ONE seat). T2: 2 farmers.
    const [f1, f2, s1] = [await makeUser(admin), await makeUser(admin), await makeUser(admin)];
    await role(f1, T, 'farmer'); await role(f2, T, 'farmer'); await role(s1, T, 'tenant_staff'); await role(s1, T, 'farmer');
    for (let i = 0; i < 2; i++) await role(await makeUser(admin), T2, 'farmer');
    await admin.query(`INSERT INTO usage_counters (tenant_id, metric_code, period, used_value) VALUES ($1, 'sms_sent', date_trunc('month', now())::date, 42)`, [T]);
    await admin.query(`INSERT INTO usage_counters (tenant_id, metric_code, period, used_value) VALUES ($1, 'sms_sent', date_trunc('month', now())::date, 7)`, [T2]);
    await admin.query(`INSERT INTO tenant_settings (tenant_id, key, value) VALUES ($1, 'plans.usage_alert_threshold_pct', '75'::jsonb)`, [T]);
  });

  afterAll(async () => { await pools?.onModuleDestroy(); await admin?.end(); });

  describe('A · plan-usage', () => {
    it('the raw pool this file used to read through sees NONE of the roster (the defect), the tenant read sees it all', async () => {
      expect((await pools.replica(0).query(MEMBER_SQL, [T])).rows[0].n).toBe('0');
      expect(await usageRepo.memberCount(T)).toBe(3);
      expect(await usageRepo.memberCount(T2)).toBe(2);
    });

    it('staff seats, plan limits, flow counters, history and the threshold are the tenant\'s own', async () => {
      expect(await usageRepo.staffSeatCount(T)).toBe(1);
      expect(await usageRepo.staffSeatCount(T2)).toBe(0);
      const plan = await usageRepo.planLimits(T);
      expect(plan.planId).toBe(planId);
      expect(plan.status).toBe('active');
      expect(plan.limits.max_farmers).toBe(5000);
      expect(await usageRepo.flowCounters(T)).toEqual({ sms_sent: 42 });
      expect(await usageRepo.flowCounters(T2)).toEqual({ sms_sent: 7 });
      const hist = await usageRepo.memberHistory(T, 3);
      expect(hist).toHaveLength(3);
      expect(hist[hist.length - 1].value).toBe(3);
      expect(await usageRepo.alertThresholdSetting(T)).toBe(75);
      expect(await usageRepo.alertThresholdSetting(T2)).toBeNull();
    });

    it('a tenant read cannot see another tenant even when asked for it by id (RLS, not only the predicate)', async () => {
      const r = await replica.forTenant(T).query<{ n: string }>(MEMBER_SQL, [T2]);
      expect(r.rows[0].n).toBe('0');
    });

    it('choosablePlans is unchanged: the same rows as the global table, read through the caller\'s tenant', async () => {
      const cards = await usageRepo.choosablePlans(T, 'IN');
      const expected = (await admin.query(`SELECT DISTINCT ON (code) code FROM plans WHERE is_active AND is_public AND country_code = 'IN' AND deleted_at IS NULL ORDER BY code, version DESC`)).rows.map((x) => x.code);
      expect(cards.length).toBeGreaterThan(0);
      expect(cards.map((c) => c.code)).toEqual(expected);
      for (const c of cards) {
        const lim = (await admin.query(`SELECT pl.limit_code, pl.limit_value::text AS v FROM plan_limits pl JOIN plans p ON p.id = pl.plan_id WHERE p.code = $1 AND p.version = $2`, [c.code, c.version])).rows;
        expect(c.limits).toEqual(Object.fromEntries(lim.map((x) => [x.limit_code, Number(x.v)])));
      }
      expect(cards.some((c) => c.code.startsWith('f4t1_'))).toBe(false);   // the private plan is not a card
      expect(await usage.choosablePlans(T2, 'in')).toEqual(cards);
    });

    it('W118 overview and the member-seat pre-check now show the real plan and count (enforcement stays OFF)', async () => {
      const v = await usage.overview(T);
      expect(v.planName).not.toBeNull();
      expect(v.subscriptionStatus).toBe('active');
      expect(v.limitsApply).toBe(true);
      expect(v.thresholdPct).toBe(75);
      expect(v.enforcementOn).toBe(false);
      const members = v.meters.find((m) => m.code === 'members')!;
      expect(members.state).toBe('counted_only');
      const seat = await usage.memberSeatState(T);
      expect(seat).toEqual({ used: 3, limit: 5000, state: 'counted_only' });
    });
  });

  describe('B · settlement-cycle display reads', () => {
    let s1: string; let s2: string; let c1: string; let cLive: string; let seller: string; let maker: string;
    beforeAll(async () => {
      seller = await makeUser(admin); maker = await makeUser(admin); const checker = await makeUser(admin);
      // 0144 allows ONE live cycle per tenant, so the earlier period is a rejected one (a decided, non-live row) and the later is live.
      c1 = (await admin.query(
        `INSERT INTO settlement_cycles (tenant_id, period_start, period_end, status, requested_by, requested_at, decided_by, decided_at, decision_note)
         VALUES ($1, '2026-10-01', '2026-10-15', 'rejected', $2, now(), $3, now(), 'the October first half does not reconcile yet') RETURNING id`, [T, maker, checker])).rows[0].id;
      cLive = (await admin.query(`INSERT INTO settlement_cycles (tenant_id, period_start, period_end, status) VALUES ($1, '2026-10-16', '2026-10-31', 'open') RETURNING id`, [T])).rows[0].id;
      await admin.query(`INSERT INTO settlement_cycles (tenant_id, period_start, period_end, status) VALUES ($1, '2026-10-01', '2026-10-15', 'open')`, [T2]);
      const stmt = (t: string, no: string, cycle: string | null, from: string, to: string) => admin.query(
        `INSERT INTO settlement_statements (tenant_id, seller_user_id, statement_no, period_start, period_end, cycle_id, gross_minor, commission_minor, tax_minor, net_minor)
         VALUES ($1, $2, $3, $5::date, $6::date, $4, 10000, 200, 36, 9764) RETURNING id`, [t, seller, no, cycle, from, to]).then((r) => r.rows[0].id as string);
      s1 = await stmt(T, `F4-${randomUUID().slice(0, 8)}`, c1, '2026-10-01', '2026-10-15');      // a cycle statement
      s2 = await stmt(T, `F4-${randomUUID().slice(0, 8)}`, null, '2026-09-30', '2026-09-30');    // a legacy daily one
      await stmt(T2, `F4-${randomUUID().slice(0, 8)}`, null, '2026-09-30', '2026-09-30');
      // 0196 lets a tenant rule be written only by a confirmed two-person proposal; this read-side spec plants the RESULT of one the
      // way store3b / hotfix4 do — triggers off on ONE fixture connection, for ONE insert, as the superuser.
      const c = await admin.connect();
      try {
        await c.query(`SET session_replication_role = replica`);
        await c.query(`INSERT INTO commission_rules (tenant_id, rate_bps, platform_share_bps, charged_to, is_active) VALUES ($1, 200, 0, 'buyer', true)`, [T]);
      } finally { await c.query(`SET session_replication_role = origin`).catch(() => undefined); c.release(); }
    });

    it('recent: the tenant\'s cycles, newest period first, none of the other tenant\'s', async () => {
      const r = await cycles.recent(T, 6);
      expect(r.map((c) => [c.periodStart, c.periodEnd, c.status])).toEqual([['2026-10-16', '2026-10-31', 'open'], ['2026-10-01', '2026-10-15', 'rejected']]);
      expect(r.every((c) => c.tenantId === T)).toBe(true);
    });

    it('live: the tenant\'s one live cycle — and W147 survives a period rollover (it used to hit uq_settlement_cycle_live)', async () => {
      const live = await cycles.live(T);
      expect([live?.id, live?.periodStart, live?.periodEnd]).toEqual([cLive, '2026-10-16', '2026-10-31']);
      // The live cycle's period ENDED weeks ago. The old raw read saw no live cycle, so ensureLive tried to open December's and the
      // unique index refused it (23505). Now it returns the live cycle, unchanged, and opens nothing.
      const before = (await admin.query(`SELECT count(*)::int AS n FROM settlement_cycles WHERE tenant_id = $1`, [T])).rows[0].n;
      const v = await cycleSvc.ensureLive(T, maker, new Date('2026-12-05T10:00:00Z'));
      expect(v.id).toBe(cLive);
      expect(v.status).toBe('open');
      expect(process.env.TZ ?? Intl.DateTimeFormat().resolvedOptions().timeZone).toMatch(/Kolkata|Calcutta/);   // the zone that exposed the day-early read
      expect((await admin.query(`SELECT count(*)::int AS n FROM settlement_cycles WHERE tenant_id = $1`, [T])).rows[0].n).toBe(before);
    });

    it('listStatements + statementCounts: the W148 list and its counts, cycle filter honoured', async () => {
      const all = await cycles.listStatements({ tenantId: T, limit: 10 });
      expect(all.map((s) => s.id).sort()).toEqual([s1, s2].sort());
      const inCycle = await cycles.listStatements({ tenantId: T, cycleId: c1, limit: 10 });
      expect(inCycle.map((s) => s.id)).toEqual([s1]);
      // the calendar days the rows HOLD, under the IST these specs run in (they used to come back a day early)
      expect(inCycle.map((s) => [s.periodStart, s.periodEnd])).toEqual([['2026-10-01', '2026-10-15']]);
      expect(await cycles.statementCounts(T)).toEqual({ total: 2, cycleBased: 1, legacyDaily: 1 });
      expect(await cycles.statementCounts(T2)).toEqual({ total: 1, cycleBased: 0, legacyDaily: 1 });
    });

    it('commissionChargedTo: the tenant\'s own active rule; a tenant with none still reads null', async () => {
      expect(await cycles.commissionChargedTo(T)).toBe('buyer');
      expect(await cycles.commissionChargedTo(T2)).toBeNull();
    });

    it('orgMonthMovements: runs as a tenant read and reconciles (no ledger rows for this tenant → zeros)', async () => {
      const m = await cycles.orgMonthMovements(T, '2026-10');
      expect(m).toEqual({ lines: [], openingMinor: '0', closingMinor: '0' });
    });
  });
});
