// apps/admin-api/src/modules/payout-ops/__tests__/follow15-batch-summary.integration.spec.ts · PC-56 FOLLOW-15 R-2 (real Postgres).
//
// The service runs as kv_admin when KV_ADMIN_URL is set (no BYPASSRLS: FORCE RLS on payout_batches is exercised), otherwise on
// DATABASE_ADMIN_URL. Fixtures are written by the owner connection. Proves:
//   • the strip's figures come from 0272's definer — one tenant's open run batch is "not yet submitted", its pending batch "awaiting a
//     checker", the queued payouts inside them are the held money (bigint minor units + currency);
//   • each read writes ONE admin-read audit row (payout.batch_summary_read) naming the operator;
//   • kv_admin itself still reads NO payout_batches row without a tenant context (no new policy), and cannot write one.
// Runs only when DATABASE_ADMIN_URL is set.
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { AdminConfig } from '../../../core/config/admin-config';
import { AdminPool } from '../../../core/database/admin-pool';
import { AdminAuditWriter } from '../../../core/audit/admin-audit.writer';
import { PayoutOpsRepository } from '../repositories/payout-ops.repository';
import { PayoutBatchesService, AdminActor } from '../services/payout-batches.service';
import { makeTenant, makeUser } from '../../../../test/integration-fixtures';

const APP_URL = process.env.DATABASE_ADMIN_URL ?? process.env.DATABASE_URL;
const SVC_URL = process.env.KV_ADMIN_URL ?? APP_URL;
const run = APP_URL ? describe : describe.skip;

run('FOLLOW-15 · R-2 the platform console counts batches through the aggregate definer (integration, real Postgres)', () => {
  let pool: AdminPool; let inspect: Pool; let svcDb: Pool; let svc: PayoutBatchesService;
  let tenant = ''; let maker = ''; let payee = '';
  const operator = randomUUID();
  const actor = (): AdminActor => ({ adminId: operator, permissions: new Set(['ledger.read']), ip: '10.0.0.15' });
  const P: string[] = [];

  beforeAll(async () => {
    const config = new AdminConfig({ NODE_ENV: 'test', DATABASE_ADMIN_URL: SVC_URL, ADMIN_JWT_SECRET: 's'.repeat(40) } as never);
    pool = new AdminPool(config);
    svc = new PayoutBatchesService(pool, new PayoutOpsRepository(pool), new AdminAuditWriter(pool));
    inspect = new Pool({ connectionString: APP_URL });
    svcDb = new Pool({ connectionString: SVC_URL, max: 1 });
    tenant = await makeTenant(inspect); maker = await makeUser(inspect); payee = await makeUser(inspect);
    const bank = randomUUID();
    await inspect.query(`INSERT INTO bank_accounts (id, user_id, tenant_id, account_kind, vault_ref) VALUES ($1, $2, $3, 'upi', 'f15_admin')`, [bank, payee, tenant]);
    const openRun = randomUUID(); const pending = randomUUID();
    await inspect.query(`INSERT INTO payout_batches (id, tenant_id, batch_type, status) VALUES ($1, $2, 'coop_dividend', 'open')`, [openRun, tenant]);
    await inspect.query(`INSERT INTO payout_batches (id, tenant_id, batch_type, status, prepared_by, prepared_at) VALUES ($1, $2, $3, 'pending_approval', $4, now() - interval '2 hours')`,
      [pending, tenant, `f15_${pending.slice(0, 8)}`, maker]);
    for (const [batch, amount] of [[openRun, 4000], [openRun, 1000], [pending, 2500]] as const) {
      const id = randomUUID(); P.push(id);
      await inspect.query(
        `INSERT INTO payouts (id, tenant_id, user_id, bank_account_id, purpose_id, reference_type, reference_id, amount_minor, currency_code, status, provider_code, idempotency_key, batch_id)
         VALUES ($1, $2, $3, $4, (SELECT id FROM lookup_values WHERE type_code = 'payout_purpose' AND code = 'dividend' AND tenant_id IS NULL LIMIT 1),
                 'follow15_fixture', $1, $5, 'INR', 'queued', 'razorpayx', $6, $7)`,
        [id, tenant, payee, bank, amount, `f15a:${id}`, batch]);
    }
  }, 30000);

  afterAll(async () => {
    await inspect?.query(`UPDATE payouts SET status = 'cancelled' WHERE id = ANY($1::uuid[]) AND status = 'queued'`, [P]).catch(() => undefined);
    await svcDb?.end(); await inspect?.end(); await pool?.onModuleDestroy();
  });

  it('the strip: this tenant has 1 awaiting its checker, 1 not yet submitted, 7500 INR held; the read is audited once', async () => {
    const s = await svc.summary(actor());
    const mine = s.awaitingChecker.find((t) => t.tenantId === tenant);
    expect(mine).toEqual({ tenantId: tenant, pendingApproval: 1, notYetSubmitted: 1, approved: 0, executing: 0,
      oldestPendingSeconds: expect.any(Number), held: [{ currencyCode: 'INR', heldMinor: '7500' }] });
    expect(mine?.oldestPendingSeconds).toBeGreaterThanOrEqual(7000);
    expect(BigInt(s.held.find((h) => h.currencyCode === 'INR')?.totalMinor ?? '0')).toBeGreaterThanOrEqual(7500n);
    const a = (await inspect.query(`SELECT actor_user_id, tenant_id, entity_type, new_value FROM audit_log WHERE action = 'payout.batch_summary_read' AND actor_user_id = $1`, [operator])).rows;
    expect(a).toHaveLength(1);
    expect(a[0]).toMatchObject({ actor_user_id: operator, tenant_id: null, entity_type: 'payout_batch_summary' });
    expect(a[0].new_value.pendingApproval).toBeGreaterThanOrEqual(1);
  });

  it('the list with no tenant: tenantRequired, no rows — but the strip is there (and audited again)', async () => {
    const r = await svc.list(actor(), { limit: 25 });
    expect([r.tenantRequired, r.items]).toEqual([true, []]);
    expect(r.awaitingChecker.some((t) => t.tenantId === tenant)).toBe(true);
    expect((await inspect.query(`SELECT count(*)::int AS n FROM audit_log WHERE action = 'payout.batch_summary_read' AND actor_user_id = $1`, [operator])).rows[0].n).toBe(2);
  });

  it('kv_admin (the service\'s own login) reads NO payout_batches / payouts row without a tenant context, and writes none', async () => {
    const who = (await svcDb.query(`SELECT current_user AS u`)).rows[0].u as string;
    if (!process.env.KV_ADMIN_URL) return;   // only meaningful as kv_admin (the follow15 admin.sh sets KV_ADMIN_URL)
    expect(who).toBe('kv_admin');
    expect((await svcDb.query(`SELECT count(*)::int AS n FROM payout_batches`)).rows[0].n).toBe(0);
    expect((await svcDb.query(`SELECT count(*)::int AS n FROM payouts`)).rows[0].n).toBe(0);
    await expect(svcDb.query(`INSERT INTO payout_batches (id, tenant_id, batch_type, status) VALUES ($1, $2, 'coop_x', 'open')`, [randomUUID(), tenant]))
      .rejects.toMatchObject({ code: '42501' });
  });
});
