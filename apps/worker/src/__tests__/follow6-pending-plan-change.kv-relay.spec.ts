// apps/worker/src/__tests__/follow6-pending-plan-change.kv-relay.spec.ts · PC-56 FOLLOW-6 M-1 → FOLLOW-10b P-1 — BUILT, DARK.
//
// FOLLOW-6 found that pending-plan-change.job.ts runs `UPDATE subscription_plan_changes SET applied_at = now() …` on the worker's kv_relay
// client while kv_relay held NOTHING on subscription_plan_changes (0126:137): the statement raised 42501, the job's catch rolled the
// transaction back and counted `worker_plan_changes_failed_total`, every hour. No scheduled downgrade has ever applied. FOLLOW-6 STOPPED it
// for the founder, with two questions (the backlog; past over-charges).
//
// FOLLOW-10b, on the founder's instruction (2026-12-06: "nothing a user sees changes until the founder switches a flag on"):
//   • 0267 grants kv_relay exactly SELECT (tenant_id, subscription_id, applied_at, direction) and UPDATE (applied_at) — so the path works
//     the day the flag goes ON — and seeds the flag `plan_downgrade_apply` OFF;
//   • the job reads that flag FIRST: OFF ⇒ it runs no other statement, touches no subscription and no plan-change row, raises nothing;
//   • HOW a downgrade applies is unchanged (the founder's call). His two questions stand, answered by process rather than by code: the
//     backlog is listed read-only by db/scripts/report-pending-plan-changes.js before anyone switches the flag ON, and credits for past
//     over-charges are a separate founder decision (docs/production-backlog/LAUNCH-FLAGS.md).
//
// What this spec proves, LOGGED IN AS kv_relay (production's worker role):
//   (1) flag OFF (as seeded) → the tick runs exactly ONE statement (the flag read), changes nothing, counts no failure, says why;
//   (2) flag ON (switched in THIS test's database only, and switched back OFF after) → one tick moves the due downgrade exactly as the
//       domain intends: plan and price moved, pointer cleared, the change row stamped applied, one audit row, one outbox event, counted
//       applied — not failed; a second tick changes nothing.
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { pendingPlanChangeJob, runPendingPlanChange, PLAN_DOWNGRADE_APPLY_FLAG } from '../jobs/pending-plan-change.job';

type Q = { rows: any[]; rowCount: number | null };
type Client = { query: (sql: string, p?: unknown[]) => Promise<Q>; release: () => void };
type PoolT = { query: (sql: string, p?: unknown[]) => Promise<Q>; connect: () => Promise<Client>; end: () => Promise<void> };
const { Pool } = createRequire(__filename)('pg') as { Pool: new (o: Record<string, unknown>) => PoolT };

const APP_URL = process.env.DATABASE_URL;
const ADMIN_URL = process.env.DATABASE_ADMIN_URL;
const run = APP_URL && ADMIN_URL ? describe : describe.skip;

run('PC-56 FOLLOW-10b P-1 · plan downgrades are built and dark: OFF does nothing, ON applies a due downgrade (integration, kv_relay login)', () => {
  let admin: PoolT; let relay: PoolT;
  const setFlag = (on: boolean) => admin.query(`UPDATE feature_flags SET is_enabled = $2, rollout_pct = 100, rules = '{}'::jsonb WHERE key = $1`, [PLAN_DOWNGRADE_APPLY_FLAG, on]);

  beforeAll(async () => {
    admin = new Pool({ connectionString: ADMIN_URL });
    await admin.query(`ALTER ROLE kv_relay WITH LOGIN PASSWORD 'dev'`);
    const u = new URL(APP_URL as string); u.username = 'kv_relay'; u.password = 'dev';
    relay = new Pool({ connectionString: u.toString(), max: 1 });
  });
  afterAll(async () => {
    await setFlag(false).catch(() => undefined);   // this database only; the seeded state is OFF
    await relay?.end(); await admin?.end();
  });

  /** A tenant with a Growth → Starter downgrade due yesterday: the subscription pointer and the waiting change row. */
  async function dueDowngrade(): Promise<{ tenant: string; sub: string; growth: string; starter: string }> {
    const tenant = randomUUID(); const sub = randomUUID();
    const plan = async (price: number) => {
      const id = randomUUID();
      await admin.query(`INSERT INTO plans (id, code, default_name, country_code, currency_code, monthly_price_minor, annual_price_minor)
                         VALUES ($1, $2, 'Test Plan', 'IN', 'INR', $3::bigint, 0)`, [id, 'p' + id.replace(/-/g, '').slice(0, 10), price]);
      return id;
    };
    const growth = await plan(99900); const starter = await plan(49900);
    await admin.query(`INSERT INTO tenants (id, slug, legal_name, display_name, tenant_type_id, country_code, status)
                       SELECT $1, $2, 'T', 'T', lv.id, 'IN', 'active' FROM lookup_values lv
                        WHERE lv.type_code = 'tenant_type' AND lv.code = 'fpo' AND lv.tenant_id IS NULL`,
      [tenant, 't' + tenant.replace(/-/g, '').slice(0, 20)]);
    await admin.query(`INSERT INTO subscriptions (id, tenant_id, plan_id, status, billing_cycle, price_minor, currency_code, current_period_start,
                                                  current_period_end, pending_plan_id, pending_effective_date, pending_price_minor, pending_reason)
                       VALUES ($1, $2, $3, 'active', 'monthly', 99900, 'INR', current_date - 20, current_date + 10, $4, current_date - 1, 49900,
                               'downgrade scheduled for the period end')`, [sub, tenant, growth, starter]);
    await admin.query(`INSERT INTO subscription_plan_changes (tenant_id, subscription_id, from_plan_id, to_plan_id, direction, effective_date,
                                                              days_in_period, days_remaining, from_price_minor, to_price_minor, currency_code, idempotency_key)
                       VALUES ($1, $2, $3, $4, 'downgrade', current_date - 1, 30, 0, 99900, 49900, 'INR', $5)`,
      [tenant, sub, growth, starter, 'follow10b-p1-' + sub]);
    return { tenant, sub, growth, starter };
  }
  const state = async (sub: string) => ({
    s: (await admin.query(`SELECT plan_id, price_minor::text AS price, pending_plan_id, pending_effective_date FROM subscriptions WHERE id = $1`, [sub])).rows[0],
    c: (await admin.query(`SELECT applied_at IS NOT NULL AS applied FROM subscription_plan_changes WHERE subscription_id = $1`, [sub])).rows,
    audit: Number((await admin.query(`SELECT count(*) AS n FROM audit_log WHERE entity_id = $1 AND action = 'subscription.plan_change_applied'`, [sub])).rows[0].n),
    events: Number((await admin.query(`SELECT count(*) AS n FROM outbox_events WHERE aggregate_id = $1 AND event_type = 'tenancy.plan_change_applied'`, [sub])).rows[0].n),
  });
  async function tick(): Promise<{ counted: Map<string, number>; gauges: Map<string, number>; sqls: string[]; report: unknown }> {
    const counted = new Map<string, number>(); const gauges = new Map<string, number>(); const sqls: string[] = [];
    const metrics = {
      inc: (n: string, l?: Record<string, string>, v = 1) => { const k = l ? `${n}${JSON.stringify(l)}` : n; counted.set(k, (counted.get(k) ?? 0) + v); },
      setGauge: (n: string, v: number) => gauges.set(n, v), observe: () => undefined,
    };
    const client = await relay.connect();
    // every statement the tick sends, recorded on the way through (the real kv_relay client still runs it)
    const spy = { query: (sql: string, p?: unknown[]) => { sqls.push(sql.replace(/\s+/g, ' ').trim()); return client.query(sql, p); } };
    try { return { counted, gauges, sqls, report: await runPendingPlanChange({ client: spy as never, metrics: metrics as never }) }; } finally { client.release(); }
  }

  it('the tick runs as kv_relay, and the flag is seeded OFF', async () => {
    expect((await relay.query(`SELECT current_user AS u`)).rows[0].u).toBe('kv_relay');
    expect((await admin.query(`SELECT is_enabled FROM feature_flags WHERE key = $1 AND deleted_at IS NULL`, [PLAN_DOWNGRADE_APPLY_FLAG])).rows).toEqual([{ is_enabled: false }]);
  });

  it('flag OFF: one statement (the flag read) and nothing else — no subscription or plan-change query, nothing moved, no error, said by name', async () => {
    const d = await dueDowngrade();
    const before = await state(d.sub);
    const t = await tick();
    expect(t.report).toEqual({ status: 'switched_off', reason: 'plan_downgrade_apply_off' });
    expect(t.sqls).toHaveLength(1);
    expect(t.sqls[0]).toMatch(/FROM feature_flags WHERE key = \$1/);
    expect(t.sqls.some((q) => /subscription/i.test(q))).toBe(false);
    expect(t.gauges.get('kv_plan_downgrade_switched_off')).toBe(1);
    expect(t.counted.get('worker_plan_changes_skipped_total{"reason":"plan_downgrade_apply_off"}')).toBe(1);
    expect(t.counted.has('worker_plan_changes_failed_total')).toBe(false);
    expect(await state(d.sub)).toEqual(before);
    expect(before.s.plan_id).toBe(d.growth);
    expect(before.c).toEqual([{ applied: false }]);
    // the registered job's own entry point is the same switch (it returns nothing; the row is still untouched)
    const c = await relay.connect();
    try { await pendingPlanChangeJob.run({ client: c as never, metrics: { inc: () => undefined, setGauge: () => undefined, observe: () => undefined } as never }); } finally { c.release(); }
    expect(await state(d.sub)).toEqual(before);
  });

  it('flag ON (this test database only): one tick moves the plan, stamps the change applied, writes the audit row and the notice, counts no failure', async () => {
    const d = await dueDowngrade();
    await setFlag(true);
    try {
      const t = await tick();
      expect(t.gauges.get('kv_plan_downgrade_switched_off')).toBe(0);
      expect(t.counted.get('worker_plan_changes_failed_total')).toBe(0);
      expect(t.counted.get('worker_plan_changes_applied_total')).toBeGreaterThanOrEqual(1);   // the OFF test's row is due too, by design
      expect(t.report).toMatchObject({ status: 'ran', failed: 0 });
      const after = await state(d.sub);
      expect(after.s).toEqual({ plan_id: d.starter, price: '49900', pending_plan_id: null, pending_effective_date: null });
      expect(after.c).toEqual([{ applied: true }]);
      expect([after.audit, after.events]).toEqual([1, 1]);
      // idempotent: a second tick finds nothing due for this subscription and stamps nothing twice
      const again = await tick();
      expect(again.counted.get('worker_plan_changes_failed_total')).toBe(0);
      expect(await state(d.sub)).toEqual(after);
    } finally { await setFlag(false); }
  });
});
