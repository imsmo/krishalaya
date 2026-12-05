// apps/worker/src/__tests__/follow6-pending-plan-change.kv-relay.spec.ts · PC-56 FOLLOW-6 M-1 — STOPPED for the founder.
//
// pending-plan-change.job.ts:67 runs `UPDATE subscription_plan_changes SET applied_at = now() …` on the worker's kv_relay client.
// kv_relay holds NOTHING on subscription_plan_changes (0126:137 granted it to kv_app only), so the statement raises 42501, the
// job's catch rolls the whole transaction back and counts `worker_plan_changes_failed_total`. No scheduled downgrade has ever
// applied in production: the tenant keeps paying the higher plan's price after the date they were shown.
//
// The fix is one grant (UPDATE (applied_at) ON subscription_plan_changes TO kv_relay). FOLLOW-6 did NOT make it, by instruction:
// the moment the grant lands, the job applies every downgrade whose date has passed — that is money, and it needs the founder.
//
// THE FOUNDER'S QUESTIONS (answer both before unskipping this spec and adding the grant in a new migration):
//   1. THE BACKLOG. When the grant lands, every subscription whose pending_effective_date is already past is moved on the next
//      hourly tick, all at once, with today's audit row and today's tenant notice. Is that the rule — apply the backlog as it
//      stands — or should a backlog be applied with the original effective date, reviewed first, or announced differently?
//      (krishalaya_dev at FOLLOW-6: 0 unapplied downgrade rows. Production must be counted before the grant.)
//   2. PAST OVER-CHARGES. A tenant whose downgrade was due on date D and who was invoiced the higher price after D was
//      over-charged by the difference for those days. Are those credited (a credit note through the wallet service, Law 2),
//      and from which date — D, or the day the grant ships?
//
// What this spec proves once unskipped: LOGGED IN AS kv_relay (production's worker role), one tick moves a due downgrade, stamps the
// change row applied and counts it applied — not failed. Today it is red with 42501 (FOLLOW-6 build notes, M-1).
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { pendingPlanChangeJob } from '../jobs/pending-plan-change.job';

type Q = { rows: any[]; rowCount: number | null };
type Client = { query: (sql: string, p?: unknown[]) => Promise<Q>; release: () => void };
type PoolT = { query: (sql: string, p?: unknown[]) => Promise<Q>; connect: () => Promise<Client>; end: () => Promise<void> };
const { Pool } = createRequire(__filename)('pg') as { Pool: new (o: Record<string, unknown>) => PoolT };

const APP_URL = process.env.DATABASE_URL;
const ADMIN_URL = process.env.DATABASE_ADMIN_URL;
const run = APP_URL && ADMIN_URL ? describe : describe.skip;

run('PC-56 FOLLOW-6 M-1 · a due downgrade applies when the worker runs as kv_relay (integration, kv_relay login)', () => {
  let admin: PoolT; let relay: PoolT;

  beforeAll(async () => {
    admin = new Pool({ connectionString: ADMIN_URL });
    await admin.query(`ALTER ROLE kv_relay WITH LOGIN PASSWORD 'dev'`);
    const u = new URL(APP_URL as string); u.username = 'kv_relay'; u.password = 'dev';
    relay = new Pool({ connectionString: u.toString(), max: 1 });
  });
  afterAll(async () => { await relay?.end(); await admin?.end(); });

  it.skip('STOPPED for the founder (FOLLOW-6 M-1): one tick moves the plan, stamps the change applied, and counts no failure', async () => {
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
      [tenant, sub, growth, starter, 'follow6-m1-' + sub]);

    const counted = new Map<string, number>();
    const metrics = { inc: (n: string, _l?: unknown, v = 1) => counted.set(n, (counted.get(n) ?? 0) + v), setGauge: () => undefined, observe: () => undefined };
    const client = await relay.connect();
    try { await pendingPlanChangeJob.run({ client: client as never, metrics: metrics as never }); } finally { client.release(); }

    expect(counted.get('worker_plan_changes_failed_total')).toBe(0);
    expect(counted.get('worker_plan_changes_applied_total')).toBe(1);
    const s = (await admin.query(`SELECT plan_id, price_minor::text AS price, pending_plan_id FROM subscriptions WHERE id = $1`, [sub])).rows[0];
    expect(s).toEqual({ plan_id: starter, price: '49900', pending_plan_id: null });
    const c = (await admin.query(`SELECT applied_at IS NOT NULL AS applied FROM subscription_plan_changes WHERE subscription_id = $1`, [sub])).rows;
    expect(c).toEqual([{ applied: true }]);
  });
});
