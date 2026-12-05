// apps/api/src/__tests__/follow2b-ops-notices.integration.spec.ts · PC-56 FOLLOW-2b, item 2 (founder N-Q1), real Postgres.
//
// The platform's in-app ops notices were half invisible and never closable: the admin reader INNER JOINed tenants (every
// tenant-NULL notice dropped) and acknowledge existed only for setup calls. Here, end to end and in the real realms:
//   • the api raises a PLATFORM notice of each of the four platform kinds through its own writer (PlatformOpsNotices, kv_app, no
//     tenant — 0252/0259's insert policy), and a tenant notice exists beside them;
//   • the admin realm (logged in as kv_admin) reads all five: the platform ones with organisation null and scope 'platform', through
//     the new ops-notices reader AND the setup-calls reader (now a LEFT JOIN);
//   • acknowledge works for every kind: acknowledged_by/at set, ONE audit row with the reason, the notice leaves the open list, and a
//     second acknowledge is refused by name (409), never silently re-stamped.
import { randomUUID } from 'node:crypto';
import { Pool, PoolClient } from 'pg';
import { makeTenant } from '../../test/helpers/fixtures';
import { AppConfig } from '../core/config/app-config';
import { PgPoolProvider } from '../core/database/pg-pool.provider';
import { ShardRouter } from '../core/sharding/shard-router';
import { PgUnitOfWork } from '../core/database/unit-of-work.pg';
import { PlatformOpsNotices, PlatformNoticeKind } from '../core/notify/ops-notice';
import { derivedRef } from '../core/notify/sms-budget';

const APP_URL = process.env.DATABASE_URL;
const ADMIN_URL = process.env.DATABASE_ADMIN_URL;
const run = APP_URL && ADMIN_URL ? describe : describe.skip;

const PLATFORM_KINDS: PlatformNoticeKind[] = ['sms_budget_80', 'sms_budget_100', 'notification_failed_final', 'order_dispute_unpausable'];
const SUMMARY: Record<PlatformNoticeKind, Record<string, string | number>> = {
  sms_budget_80: { day: '2026-12-05', spentPaise: 80000, capPaise: 100000, thresholdPct: 80 },
  sms_budget_100: { day: '2026-12-05', spentPaise: 100000, capPaise: 100000, thresholdPct: 100 },
  notification_failed_final: { eventCode: 'order.placed', channel: 'sms', attempts: 5, reason: 'provider_rejected' },
  order_dispute_unpausable: { tenantId: randomUUID(), orderId: randomUUID(), disputeId: randomUUID(), orderStatus: 'delivered' },
};

run('PC-56 FOLLOW-2b · platform ops notices are seen and closed in the admin realm (integration, real Postgres)', () => {
  let admin: Pool; let adminRealm: Pool; let pools: PgPoolProvider;
  let ops: any; let setupCalls: any;
  const staff = { userId: randomUUID(), roles: ['platform_support_oversight'], ip: '10.0.0.7', requestId: 'follow2b-notices' } as any;
  const tenant = randomUUID();
  const platformIds = new Map<PlatformNoticeKind, string>();
  let tenantNoticeId = '';

  beforeAll(async () => {
    admin = new Pool({ connectionString: ADMIN_URL });
    await admin.query(`ALTER ROLE kv_admin WITH LOGIN PASSWORD 'dev'`);   // as db/local/local-login-roles.sql
    const u = new URL(APP_URL as string); u.username = 'kv_admin'; u.password = 'dev';
    adminRealm = new Pool({ connectionString: u.toString(), max: 2 });
    expect((await adminRealm.query(`SELECT current_user AS u`)).rows[0].u).toBe('kv_admin');

    const config = new AppConfig({ NODE_ENV: 'test', DATABASE_URL: APP_URL, JWT_ACCESS_SECRET: 'itest-secret-itest-secret', AUTH_HASH_PEPPER: 'itest-pepper-itest-pepper-32x!!', SHARD_COUNT: '1' });
    pools = new PgPoolProvider(config);
    const notices = new PlatformOpsNotices(new PgUnitOfWork(pools, new ShardRouter(config)));
    const seed = randomUUID();
    for (const k of PLATFORM_KINDS) expect(await notices.raise(k, seed, SUMMARY[k])).toBe(true);
    for (const k of PLATFORM_KINDS) {
      const r = (await admin.query(`SELECT id, tenant_id FROM platform_ops_notices WHERE kind = $1 AND ref_id = $2::uuid`, [k, derivedRef(`${k}:${seed}`)])).rows;
      expect(r).toHaveLength(1);
      expect(r[0].tenant_id).toBeNull();
      platformIds.set(k, r[0].id);
    }

    await makeTenant(admin, tenant, 'F2N');
    tenantNoticeId = (await admin.query(
      `INSERT INTO platform_ops_notices (tenant_id, kind, ref_id, summary) VALUES ($1, 'setup_call_requested', $2, '{"language":"gu"}'::jsonb) RETURNING id`,
      [tenant, randomUUID()])).rows[0].id;

    // the admin realm's own services, on a kv_admin pool (as tenant-swd's C3 does)
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { OpsNoticesService } = require('../../../admin-api/src/modules/ops-notices/ops-notices.service');
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { SetupCallsOpsService } = require('../../../admin-api/src/modules/setup-calls-ops/setup-calls-ops.service');
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { AdminAuditWriter } = require('../../../admin-api/src/core/audit/admin-audit.writer');
    const pool = { query: (t: string, p?: unknown[]) => adminRealm.query(t, p as never[]), withTx: async (fn: (c: PoolClient) => Promise<unknown>) => {
      const c = await adminRealm.connect(); try { await c.query('BEGIN'); const o = await fn(c); await c.query('COMMIT'); return o; } catch (e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); } } };
    ops = new OpsNoticesService(pool, new AdminAuditWriter(pool));
    setupCalls = new SetupCallsOpsService(pool, new AdminAuditWriter(pool));
  }, 60_000);

  afterAll(async () => { await pools?.onModuleDestroy(); await adminRealm?.end(); await admin?.end(); });

  it('a NULL-tenant notice of every platform kind appears in the admin reader, organisation null, scope platform — beside the tenant one', async () => {
    const open = await ops.listOpen({ limit: 200 });
    for (const k of PLATFORM_KINDS) {
      const n = open.find((x: { id: string }) => x.id === platformIds.get(k));
      expect(n).toMatchObject({ kind: k, scope: 'platform', tenantId: null, organisation: null });
      expect(n.summary).toEqual(SUMMARY[k]);
      expect(n.ageSeconds).toBeGreaterThanOrEqual(0);
    }
    expect(open.find((x: { id: string }) => x.id === tenantNoticeId)).toMatchObject({ kind: 'setup_call_requested', scope: 'tenant', tenantId: tenant, organisation: expect.any(String) });
    // the scope filter splits them
    const platformOnly = await ops.listOpen({ scope: 'platform', limit: 200 });
    expect(platformOnly.every((x: { tenantId: string | null }) => x.tenantId === null)).toBe(true);
    expect(platformOnly.some((x: { id: string }) => x.id === tenantNoticeId)).toBe(false);
    const tenantOnly = await ops.listOpen({ scope: 'tenant', limit: 200 });
    expect(tenantOnly.some((x: { id: string }) => x.id === tenantNoticeId)).toBe(true);
    expect(tenantOnly.some((x: { id: string }) => x.id === platformIds.get('sms_budget_80'))).toBe(false);
  });

  it('the setup-calls reader (now a LEFT JOIN) no longer drops them either', async () => {
    const all = await setupCalls.notices(200);
    for (const k of PLATFORM_KINDS) expect(all.find((x: { id: string }) => x.id === platformIds.get(k))).toMatchObject({ kind: k, tenantId: null, organisation: null });
  });

  it('acknowledge works for EVERY kind: stamped, audited once with the reason, gone from the open list; a second is a 409', async () => {
    for (const id of [...platformIds.values(), tenantNoticeId]) {
      const out = await ops.acknowledge(staff, id, { reason: 'Seen and handled by the support desk' });
      expect(out.id).toBe(id);
      const row = (await admin.query(`SELECT acknowledged_by::text b, acknowledged_at FROM platform_ops_notices WHERE id = $1`, [id])).rows[0];
      expect(row.b).toBe(staff.userId);
      expect(row.acknowledged_at).not.toBeNull();
      const aud = (await admin.query(`SELECT actor_user_id::text a, reason, new_value FROM audit_log WHERE entity_id = $1 AND action = 'ops_notice.acknowledged'`, [id])).rows;
      expect(aud).toHaveLength(1);
      expect(aud[0]).toMatchObject({ a: staff.userId, reason: 'Seen and handled by the support desk' });
      expect(aud[0].new_value).toMatchObject({ acknowledged: true, kind: out.kind });
      await expect(ops.acknowledge(staff, id, { reason: 'again, by mistake' })).rejects.toMatchObject({ status: 409, response: { code: 'OPS_NOTICE_ALREADY_ACKNOWLEDGED' } });
      expect((await admin.query(`SELECT count(*)::int n FROM audit_log WHERE entity_id = $1 AND action = 'ops_notice.acknowledged'`, [id])).rows[0].n).toBe(1);
    }
    const open = await ops.listOpen({ limit: 200 });
    for (const id of [...platformIds.values(), tenantNoticeId]) expect(open.some((x: { id: string }) => x.id === id)).toBe(false);
  });

  it('an unknown notice is a 404; a missing reason is refused before anything is written', async () => {
    await expect(ops.acknowledge(staff, randomUUID(), { reason: 'Seen and handled' })).rejects.toMatchObject({ status: 404 });
    const fresh = (await admin.query(`INSERT INTO platform_ops_notices (tenant_id, kind, ref_id, summary) VALUES ($1, 'setup_call_requested', $2, '{}'::jsonb) RETURNING id`, [tenant, randomUUID()])).rows[0].id;
    await expect(ops.acknowledge(staff, fresh, { reason: ' ' })).rejects.toMatchObject({ status: 400 });
    expect((await admin.query(`SELECT acknowledged_at FROM platform_ops_notices WHERE id = $1`, [fresh])).rows[0].acknowledged_at).toBeNull();
    await admin.query(`UPDATE platform_ops_notices SET acknowledged_at = now() WHERE id = $1`, [fresh]);   // tidy: leave nothing open
  });
});
