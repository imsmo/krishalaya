// apps/worker/src/__tests__/follow14-plan-change-notice.kv-relay.spec.ts · PC-56 FOLLOW-14 F13-3 — THE PLAN-CHANGE NOTICE REACHES THE OWNERS.
//
// FOLLOW-13 finding F13-3: `tenancy.plan_change_applied` (written by pending-plan-change.job.ts the moment a scheduled downgrade applies,
// dark behind `plan_downgrade_apply`) named no person and had no map row or copy, so it reached nobody. FOLLOW-14 adds, additively, the
// tenant's owners (`recipientUserIds`: its active, unsuspended tenant_admin holders), both plan NAMES and the date as the copy prints it.
// What this spec proves, LOGGED IN AS kv_relay (production's worker role), with the flag switched ON in this test database only:
//   • the tick still applies the downgrade (the move is unchanged), and the one outbox event now carries exactly the owners — not a
//     suspended admin, not a revoked (inactive) admin, not a staff member — plus fromPlanName / toPlanName / effectiveOn, every earlier
//     payload key unchanged;
//   • the reads it needed run as kv_relay without a refusal: user_tenant_roles / roles / tenant_member_suspensions (held since 0149) and
//     plans (id, default_name) — 0271's grant, and nothing more on plans (a price column is still refused).
import { createRequire } from 'node:module';
import { randomBytes, randomUUID } from 'node:crypto';
import { runPendingPlanChange, PLAN_DOWNGRADE_APPLY_FLAG } from '../jobs/pending-plan-change.job';

type Q = { rows: any[]; rowCount: number | null };
type Client = { query: (sql: string, p?: unknown[]) => Promise<Q>; release: () => void };
type PoolT = { query: (sql: string, p?: unknown[]) => Promise<Q>; connect: () => Promise<Client>; end: () => Promise<void> };
const { Pool } = createRequire(__filename)('pg') as { Pool: new (o: Record<string, unknown>) => PoolT };

const APP_URL = process.env.DATABASE_URL;
const ADMIN_URL = process.env.DATABASE_ADMIN_URL;
const run = APP_URL && ADMIN_URL ? describe : describe.skip;

run('PC-56 FOLLOW-14 F13-3 · tenancy.plan_change_applied names the tenant\'s owners and both plans (integration, kv_relay login)', () => {
  let admin: PoolT; let relay: PoolT;
  const setFlag = (on: boolean) => admin.query(`UPDATE feature_flags SET is_enabled = $2, rollout_pct = 100, rules = '{}'::jsonb WHERE key = $1`, [PLAN_DOWNGRADE_APPLY_FLAG, on]);
  const tenant = randomUUID(); const sub = randomUUID();
  const U = { owner1: randomUUID(), owner2: randomUUID(), suspended: randomUUID(), revoked: randomUUID(), staff: randomUUID() };
  let growth = ''; let starter = '';

  beforeAll(async () => {
    admin = new Pool({ connectionString: ADMIN_URL });
    const pw = randomBytes(24).toString('hex');   // hex only: safe inside the literal below; made at run time, never stored
    await admin.query(`ALTER ROLE kv_relay WITH LOGIN PASSWORD '${pw}'`);
    const u = new URL(APP_URL as string); u.username = 'kv_relay'; u.password = pw;
    relay = new Pool({ connectionString: u.toString(), max: 1 });
    expect((await admin.query(`SELECT is_enabled FROM feature_flags WHERE key = $1`, [PLAN_DOWNGRADE_APPLY_FLAG])).rows).toEqual([{ is_enabled: false }]);

    const plan = async (name: string, price: number) => {
      const id = randomUUID();
      await admin.query(`INSERT INTO plans (id, code, default_name, country_code, currency_code, monthly_price_minor, annual_price_minor)
                         VALUES ($1, $2, $3, 'IN', 'INR', $4::bigint, 0)`, [id, 'f14' + id.replace(/-/g, '').slice(0, 10), name, price]);
      return id;
    };
    growth = await plan('F14 Growth', 99900); starter = await plan('F14 Starter', 49900);
    await admin.query(`INSERT INTO tenants (id, slug, legal_name, display_name, tenant_type_id, country_code, status)
                       SELECT $1, $2, 'T', 'T', lv.id, 'IN', 'active' FROM lookup_values lv
                        WHERE lv.type_code = 'tenant_type' AND lv.code = 'fpo' AND lv.tenant_id IS NULL`, [tenant, 'f14' + tenant.replace(/-/g, '').slice(0, 20)]);
    for (const id of Object.values(U)) {
      await admin.query(`INSERT INTO users (id, phone, full_name) VALUES ($1, $2, 'F14 Person')`, [id, '+9197' + Math.floor(10000000 + Math.random() * 89999999)]);
    }
    const grant = (user: string, role: string, active = true) => admin.query(
      `INSERT INTO user_tenant_roles (user_id, tenant_id, role_id, is_active) SELECT $1, $2, r.id, $4 FROM roles r WHERE r.code = $3`, [user, tenant, role, active]);
    await grant(U.owner1, 'tenant_admin'); await grant(U.owner2, 'tenant_admin'); await grant(U.suspended, 'tenant_admin');
    await grant(U.revoked, 'tenant_admin', false); await grant(U.staff, 'tenant_staff');
    await admin.query(`INSERT INTO tenant_member_suspensions (tenant_id, user_id, reason, suspended_by) VALUES ($1, $2, 'F14: suspended admin is not told', $3)`,
      [tenant, U.suspended, U.owner1]);
    await admin.query(`INSERT INTO subscriptions (id, tenant_id, plan_id, status, billing_cycle, price_minor, currency_code, current_period_start,
                                                  current_period_end, pending_plan_id, pending_effective_date, pending_price_minor, pending_reason)
                       VALUES ($1, $2, $3, 'active', 'monthly', 99900, 'INR', current_date - 20, current_date + 10, $4, DATE '2026-12-01', 49900,
                               'downgrade scheduled for the period end')`, [sub, tenant, growth, starter]);
    await admin.query(`INSERT INTO subscription_plan_changes (tenant_id, subscription_id, from_plan_id, to_plan_id, direction, effective_date,
                                                              days_in_period, days_remaining, from_price_minor, to_price_minor, currency_code, idempotency_key)
                       VALUES ($1, $2, $3, $4, 'downgrade', DATE '2026-12-01', 30, 0, 99900, 49900, 'INR', $5)`, [tenant, sub, growth, starter, 'follow14-f13-3-' + sub]);
  });
  afterAll(async () => {
    await setFlag(false).catch(() => undefined);   // this database only; the seeded state is OFF
    await relay?.end(); await admin?.end();
  });

  it('ON (this test database only): the downgrade applies as before, and the ONE notice carries the owners and both plan names', async () => {
    await setFlag(true);
    const counted = new Map<string, number>();
    const metrics = { inc: (n: string, _l?: unknown, v = 1) => counted.set(n, (counted.get(n) ?? 0) + v), setGauge: () => undefined, observe: () => undefined };
    const client = await relay.connect();
    try {
      expect((await client.query(`SELECT current_user AS u`)).rows[0].u).toBe('kv_relay');
      const report = await runPendingPlanChange({ client: client as never, metrics: metrics as never });
      expect(report).toMatchObject({ status: 'ran', failed: 0 });
    } finally { client.release(); await setFlag(false); }
    expect(counted.get('worker_plan_changes_failed_total')).toBe(0);
    expect((await admin.query(`SELECT plan_id FROM subscriptions WHERE id = $1`, [sub])).rows[0].plan_id).toBe(starter);
    const ev = (await admin.query(`SELECT payload FROM outbox_events WHERE aggregate_id = $1 AND event_type = 'tenancy.plan_change_applied'`, [sub])).rows;
    expect(ev).toHaveLength(1);
    expect(ev[0].payload).toEqual({
      v: 1, subscriptionId: sub, tenantId: tenant, planId: starter, priceMinor: '49900', effectiveDate: '2026-12-01',
      dedupeKey: `plan_change_applied:${sub}:2026-12-01`,
      fromPlanId: growth, fromPlanName: 'F14 Growth', toPlanName: 'F14 Starter', effectiveOn: '01/12/2026',
      recipientUserIds: [U.owner1, U.owner2].sort(),
    });
  });

  it('kv_relay reads plan names, and still no price: plans (id, default_name) only', async () => {
    await expect(relay.query(`SELECT id, default_name FROM plans WHERE id = $1`, [growth])).resolves.toMatchObject({ rows: [{ id: growth, default_name: 'F14 Growth' }] });
    await expect(relay.query(`SELECT monthly_price_minor FROM plans WHERE id = $1`, [growth])).rejects.toMatchObject({ code: '42501' });
  });
});
