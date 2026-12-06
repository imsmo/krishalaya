// apps/admin-api/src/modules/payout-ops/__tests__/follow23-admin-word.integration.spec.ts · PC-56 FOLLOW-23 N-3 (F22-2) — real Postgres.
//
// The service runs as kv_admin when KV_ADMIN_URL is set (FORCE RLS on payouts / payout_batches; the batch is read inside its tenant),
// otherwise on DATABASE_ADMIN_URL. Fixture rows are written by the owner with triggers off (the house fixture pattern): one batch holding a
// failed LOAN payout, a failed CO-OP payout and a failed MEMBER withdrawal, each resting at `reversed` exactly as FOLLOW-21 leaves them.
// Proves W067's rows say `not_paid` for the loan and co-op and `reversed` (money returned) for the member, and that the payout-counts
// figure, read on the owner connection over the same window, counts them apart.
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { AdminConfig } from '../../../core/config/admin-config';
import { AdminPool } from '../../../core/database/admin-pool';
import { AdminAuditWriter } from '../../../core/audit/admin-audit.writer';
import { PayoutOpsRepository } from '../repositories/payout-ops.repository';
import { PayoutBatchesService, AdminActor } from '../services/payout-batches.service';
import { ReportsPlaneRepository } from '../../platform-reports/repositories/reports-plane.repository';
import { makeTenant, makeUser } from '../../../../test/integration-fixtures';

const APP_URL = process.env.DATABASE_ADMIN_URL ?? process.env.DATABASE_URL;
const SVC_URL = process.env.KV_ADMIN_URL ?? APP_URL;
const run = APP_URL ? describe : describe.skip;

run('FOLLOW-23 · N-3 the admin realm says "not paid" for a failed loan / co-op payout (integration, real Postgres)', () => {
  let pool: AdminPool; let ownerPool: AdminPool; let inspect: Pool; let svc: PayoutBatchesService;
  let tenant = ''; const batch = randomUUID();
  const ids = { loan: randomUUID(), coop: randomUUID(), member: randomUUID() };
  const actor = (): AdminActor => ({ adminId: randomUUID(), permissions: new Set(['payouts.approve', 'ledger.read']), ip: '10.0.0.23' });
  const from = new Date(Date.now() - 60_000);

  beforeAll(async () => {
    const config = new AdminConfig({ NODE_ENV: 'test', DATABASE_ADMIN_URL: SVC_URL, ADMIN_JWT_SECRET: 's'.repeat(40) } as never);
    pool = new AdminPool(config);
    ownerPool = new AdminPool(new AdminConfig({ NODE_ENV: 'test', DATABASE_ADMIN_URL: APP_URL, ADMIN_JWT_SECRET: 's'.repeat(40) } as never));
    svc = new PayoutBatchesService(pool, new PayoutOpsRepository(pool), new AdminAuditWriter(pool));
    inspect = new Pool({ connectionString: APP_URL });
    tenant = await makeTenant(inspect); const payee = await makeUser(inspect);
    const bank = randomUUID(); const runId = randomUUID(); const app = randomUUID();
    const c = await inspect.connect();
    try {
      await c.query('BEGIN'); await c.query('SET LOCAL session_replication_role = replica');
      await c.query(`INSERT INTO bank_accounts (id, user_id, tenant_id, account_kind, vault_ref) VALUES ($1, $2, $3, 'upi', 'f23_admin')`, [bank, payee, tenant]);
      await c.query(`INSERT INTO payout_batches (id, tenant_id, batch_type, status) VALUES ($1, $2, 'loan_disbursement', 'open')`, [batch, tenant]);
      const rows: Array<[string, string, string | null, string | null, string | null]> = [
        [ids.loan, `loan-disb:${runId}:${app}`, 'loan_application', app, null],
        [ids.coop, `coop-run:${runId}:${payee}`, 'coop_payout_run', runId, null],
        [ids.member, `payout:${ids.member}`, null, null, randomUUID()],
      ];
      for (const [id, key, rt, rid, txn] of rows) {
        await c.query(
          `INSERT INTO payouts (id, tenant_id, user_id, bank_account_id, purpose_id, reference_type, reference_id, amount_minor, currency_code, status,
                                provider_code, idempotency_key, ledger_txn_id, batch_id)
           VALUES ($1, $2, $3, $4, (SELECT id FROM lookup_values WHERE type_code = 'payout_purpose' AND code = 'dividend' AND tenant_id IS NULL LIMIT 1),
                   $5, $6, 2300, 'INR', 'reversed', 'razorpayx', $7, $8, $9)`, [id, tenant, payee, bank, rt, rid, key, txn, batch]);
      }
      await c.query('COMMIT');
    } catch (e) { await c.query('ROLLBACK').catch(() => undefined); throw e; } finally { c.release(); }
  }, 30000);

  afterAll(async () => {
    await inspect?.query(`UPDATE payouts SET status = 'cancelled' WHERE id = ANY($1::uuid[])`, [Object.values(ids)]).catch(() => undefined);
    await inspect?.end(); await pool?.onModuleDestroy(); await ownerPool?.onModuleDestroy();
  });

  it('W067 detail, inside the batch\'s tenant: loan and co-op → not_paid (nothing returned); member → reversed (money returned); status is still reversed', async () => {
    const d = await svc.detail(actor(), tenant, batch, { limit: 25 });
    const by = new Map(d!.payouts.map((p) => [p.id, [p.status, p.displayStatus, p.moneyReturned]]));
    expect(Object.fromEntries(Object.entries(ids).map(([k, id]) => [k, by.get(id)]))).toEqual({
      loan: ['reversed', 'not_paid', false], coop: ['reversed', 'not_paid', false], member: ['reversed', 'reversed', true],
    });
  });

  it('the payout-counts figure (owner connection, this window) counts the two never-paid payouts apart from the member\'s returned money', async () => {
    // FOLLOW-24 D-1: the counts now come from 0279's definer (window start only; it ends at the read)
    const before = await new ReportsPlaneRepository(ownerPool).payoutOutcomes(from);
    const all = (await inspect.query(`SELECT count(*)::int AS n FROM payouts WHERE status = 'reversed' AND created_at >= $1`, [from.toISOString()])).rows[0].n;
    expect(before.reversed + before.notPaid).toBe(all);
    expect(before.notPaid).toBeGreaterThanOrEqual(2);
    expect(before.reversed).toBeGreaterThanOrEqual(1);
  });
});
