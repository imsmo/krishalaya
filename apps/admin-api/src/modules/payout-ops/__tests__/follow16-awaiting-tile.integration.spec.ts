// apps/admin-api/src/modules/payout-ops/__tests__/follow16-awaiting-tile.integration.spec.ts · PC-56 FOLLOW-16 F15-3 (real Postgres).
//
// The service runs as kv_admin when KV_ADMIN_URL is set (no BYPASSRLS: FORCE RLS on payouts / payout_batches is exercised), otherwise on
// DATABASE_ADMIN_URL. Fixtures are written, and the TRUE pending total is computed, by the owner connection. Proves:
//   • the settlement board's "Awaiting payout" tile equals the real Σ of queued payouts inside open / pending_approval batches across every
//     tenant (and is > 0) — the figure the old raw read, under RLS, showed as 0;
//   • the read is audited ONCE per board (payout.batch_summary_read, view settlement.awaiting_payout), naming the operator.
// Runs only when DATABASE_ADMIN_URL is set.
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { AdminConfig } from '../../../core/config/admin-config';
import { AdminPool } from '../../../core/database/admin-pool';
import { AdminAuditWriter } from '../../../core/audit/admin-audit.writer';
import { PayoutOpsRepository } from '../repositories/payout-ops.repository';
import { SettlementOversightService } from '../services/settlement-oversight.service';
import type { AdminActor } from '../services/payout-batches.service';
import { makeTenant, makeUser } from '../../../../test/integration-fixtures';

const APP_URL = process.env.DATABASE_ADMIN_URL ?? process.env.DATABASE_URL;
const SVC_URL = process.env.KV_ADMIN_URL ?? APP_URL;
const run = APP_URL ? describe : describe.skip;

run('FOLLOW-16 · F15-3 the awaiting-payout tile shows the real pending total (integration, real Postgres)', () => {
  let pool: AdminPool; let inspect: Pool; let svc: SettlementOversightService;
  const operator = randomUUID();
  const actor = (): AdminActor => ({ adminId: operator, permissions: new Set(['settlement.read']), ip: '10.0.0.16' });
  const P: string[] = [];
  const trueTotal = async () => (await inspect.query(
    `SELECT COALESCE(sum(p.amount_minor), 0)::text AS s, count(DISTINCT b.id)::int AS n
       FROM payouts p JOIN payout_batches b ON b.id = p.batch_id AND b.tenant_id = p.tenant_id
      WHERE b.tenant_id IS NOT NULL AND b.status IN ('open', 'pending_approval') AND p.status = 'queued' AND p.currency_code = 'INR'`)).rows[0] as { s: string; n: number };

  beforeAll(async () => {
    const config = new AdminConfig({ NODE_ENV: 'test', DATABASE_ADMIN_URL: SVC_URL, ADMIN_JWT_SECRET: 's'.repeat(40) } as never);
    pool = new AdminPool(config);
    svc = new SettlementOversightService(pool, new PayoutOpsRepository(pool), new AdminAuditWriter(pool));
    inspect = new Pool({ connectionString: APP_URL });
    // two tenants, each holding money behind an unsigned batch: an open run batch, and a pending one with its maker
    for (const [kind, amounts] of [['open', [4100, 900]], ['pending_approval', [2600]]] as const) {
      const tenant = await makeTenant(inspect); const payee = await makeUser(inspect); const maker = await makeUser(inspect);
      const bank = randomUUID(); const batch = randomUUID();
      await inspect.query(`INSERT INTO bank_accounts (id, user_id, tenant_id, account_kind, vault_ref) VALUES ($1, $2, $3, 'upi', 'f16_admin')`, [bank, payee, tenant]);
      if (kind === 'open') await inspect.query(`INSERT INTO payout_batches (id, tenant_id, batch_type, status) VALUES ($1, $2, 'coop_dividend', 'open')`, [batch, tenant]);
      else await inspect.query(`INSERT INTO payout_batches (id, tenant_id, batch_type, status, prepared_by, prepared_at) VALUES ($1, $2, $3, 'pending_approval', $4, now())`,
        [batch, tenant, `f16_${batch.slice(0, 8)}`, maker]);
      for (const amount of amounts) {
        const id = randomUUID(); P.push(id);
        await inspect.query(
          `INSERT INTO payouts (id, tenant_id, user_id, bank_account_id, purpose_id, reference_type, reference_id, amount_minor, currency_code, status, provider_code, idempotency_key, batch_id)
           VALUES ($1, $2, $3, $4, (SELECT id FROM lookup_values WHERE type_code = 'payout_purpose' AND code = 'dividend' AND tenant_id IS NULL LIMIT 1),
                   'follow16_fixture', $1, $5, 'INR', 'queued', 'razorpayx', $6, $7)`,
          [id, tenant, payee, bank, amount, `f16a:${id}`, batch]);
      }
    }
  }, 30000);

  afterAll(async () => {
    await inspect?.query(`UPDATE payouts SET status = 'cancelled' WHERE id = ANY($1::uuid[]) AND status = 'queued'`, [P]).catch(() => undefined);
    await inspect?.end(); await pool?.onModuleDestroy();
  });

  it('the tile equals the real pending total across tenants (owner-computed, > 0, includes this spec\'s 7600) and is audited once', async () => {
    const want = await trueTotal();
    expect(BigInt(want.s)).toBeGreaterThanOrEqual(7600n);
    const b = await svc.board(actor(), { limit: 5 });
    expect(b.tiles.awaitingPayout).toMatchObject({ known: true, minor: want.s });
    expect(Number(b.tiles.awaitingPayout.known ? (b.tiles.awaitingPayout as { note: string | null }).note : -1)).toBeGreaterThanOrEqual(want.n);
    const a = (await inspect.query(`SELECT actor_user_id, tenant_id, entity_type, new_value FROM audit_log WHERE action = 'payout.batch_summary_read' AND actor_user_id = $1`, [operator])).rows;
    expect(a).toHaveLength(1);
    expect(a[0]).toMatchObject({ actor_user_id: operator, tenant_id: null, entity_type: 'payout_batch_summary',
      new_value: { view: 'settlement.awaiting_payout', tile: { minor: want.s } } });
  });

  it('as the service\'s own login, the raw tables still show nothing without a tenant (the reason the tile moved to the definer)', async () => {
    if (!process.env.KV_ADMIN_URL) return;   // only meaningful as kv_admin (the follow16 admin.sh sets KV_ADMIN_URL)
    const c = new Pool({ connectionString: SVC_URL, max: 1 });
    try {
      expect((await c.query(`SELECT current_user AS u`)).rows[0].u).toBe('kv_admin');
      const raw = (await c.query(`SELECT count(*)::int AS n FROM payouts p JOIN payout_batches b ON b.id = p.batch_id WHERE p.status = 'queued'`)).rows[0].n;
      expect(raw).toBe(0);
    } finally { await c.end(); }
  });
});
