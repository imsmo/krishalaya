// apps/admin-api/src/modules/payout-ops/__tests__/follow12-payout-decisions.integration.spec.ts · PC-56 FOLLOW-12.
//
// REAL Postgres. The service runs as kv_admin when KV_ADMIN_URL is set (no BYPASSRLS: FORCE RLS on payout_batches is exercised),
// otherwise on DATABASE_ADMIN_URL. Fixtures are written by the owner connection. Proves the god-mode console obeys the batch
// state machine, refusing BY NAME, with each read and write scoped to the batch's tenant inside its transaction:
//   • approve open → PAYOUT_BATCH_NOT_PENDING; approve by the maker → PAYOUT_BATCH_SAME_PERSON;
//   • approve pending_approval by a different operator → PAYOUT_BATCH_PLATFORM_CANNOT_DECIDE (the lead's STOP: no lawful platform
//     write exists for it — build_follow12_notes.md §STOP); nothing written, no audit row;
//   • return open → PAYOUT_BATCH_NOT_PENDING; return with 19 characters → PAYOUT_BATCH_NOTE_TOO_SHORT, with 20 → the machine has no
//     return edge → PAYOUT_BATCH_PLATFORM_CANNOT_DECIDE;
//   • a batch id of ANOTHER tenant → PAYOUT_BATCH_NOT_FOUND (404) / a null detail, never that tenant's row;
//   • the one batch write left (the preflight record) is audited with the operator and the tenant.
// Runs only when DATABASE_ADMIN_URL is set.
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { AdminConfig } from '../../../core/config/admin-config';
import { AdminPool } from '../../../core/database/admin-pool';
import { AdminAuditWriter } from '../../../core/audit/admin-audit.writer';
import { PayoutOpsRepository } from '../repositories/payout-ops.repository';
import { PayoutBatchesService, AdminActor } from '../services/payout-batches.service';
import { PayoutBatchRefusedError } from '../domain/payout-ops.errors';
import { RETURN_REASON_MIN } from '../domain/batch-approval';
import { makeTenant, makeUser } from '../../../../test/integration-fixtures';

const APP_URL = process.env.DATABASE_ADMIN_URL ?? process.env.DATABASE_URL;
const SVC_URL = process.env.KV_ADMIN_URL ?? APP_URL;
const run = APP_URL ? describe : describe.skip;

const actor = (adminId: string): AdminActor => ({ adminId, permissions: new Set(['payouts.approve', 'ledger.read']), ip: '10.0.0.1' });
const REASON = 'Three payees have lapsed KYC; rebuild after re-verification.';

/** The named refusal a call ends in (code + HTTP status), or 'resolved'. */
async function refusal(p: Promise<unknown>): Promise<[string, number] | 'resolved'> {
  try { await p; return 'resolved'; } catch (e) {
    if (e instanceof PayoutBatchRefusedError) return [e.code, e.getStatus()];
    throw e;
  }
}

run('FOLLOW-12 · the god-mode console obeys the batch state machine (integration, real Postgres)', () => {
  let pool: AdminPool; let inspect: Pool; let svc: PayoutBatchesService;
  let tenantA = ''; let tenantB = ''; let maker = ''; let makerB = '';
  let pendingA = ''; let openA = ''; let pendingB = '';
  const operator = randomUUID();

  const row = async (id: string) => (await inspect.query(
    `SELECT status, decided_by, approved_by_admin_id, returned_by_admin_id, return_reason, preflight_at FROM payout_batches WHERE id=$1`, [id])).rows[0];
  const auditCount = async (id: string, action?: string) => (await inspect.query(
    `SELECT count(*)::int AS n FROM audit_log WHERE entity_id=$1 ${action ? 'AND action=$2' : ''}`, action ? [id, action] : [id])).rows[0].n as number;

  async function pending(tenant: string, prep: string): Promise<string> {
    const id = randomUUID();
    await inspect.query(
      `INSERT INTO payout_batches (id, tenant_id, batch_type, status, prepared_by, prepared_at) VALUES ($1,$2,$3,'pending_approval',$4,now())`,
      [id, tenant, `f12_${id.slice(0, 8)}`, prep]);
    return id;
  }

  beforeAll(async () => {
    const config = new AdminConfig({ NODE_ENV: 'test', DATABASE_ADMIN_URL: SVC_URL, ADMIN_JWT_SECRET: 's'.repeat(40) } as never);
    pool = new AdminPool(config);
    svc = new PayoutBatchesService(pool, new PayoutOpsRepository(pool), new AdminAuditWriter(pool));
    inspect = new Pool({ connectionString: APP_URL });
    tenantA = await makeTenant(inspect); tenantB = await makeTenant(inspect);
    maker = await makeUser(inspect); makerB = await makeUser(inspect);
    pendingA = await pending(tenantA, maker);
    pendingB = await pending(tenantB, makerB);
    openA = randomUUID();
    // The loan / co-op run batch's real shape: open, no maker.
    await inspect.query(`INSERT INTO payout_batches (id, tenant_id, batch_type, status) VALUES ($1,$2,$3,'open')`, [openA, tenantA, `f12run_${openA.slice(0, 8)}`]);
  }, 30000);

  afterAll(async () => { await inspect?.end(); await pool?.onModuleDestroy(); });

  it('approve an OPEN batch → PAYOUT_BATCH_NOT_PENDING (409), not a raw CHECK error; nothing changes', async () => {
    const before = await row(openA);
    expect(await refusal(svc.approve(actor(operator), tenantA, openA))).toEqual(['PAYOUT_BATCH_NOT_PENDING', 409]);
    expect(await row(openA)).toEqual(before);
    expect(before.status).toBe('open');
  });

  it('approve pending_approval by a DIFFERENT operator → PAYOUT_BATCH_PLATFORM_CANNOT_DECIDE (the STOP); not approved, not audited', async () => {
    expect(await refusal(svc.approve(actor(operator), tenantA, pendingA))).toEqual(['PAYOUT_BATCH_PLATFORM_CANNOT_DECIDE', 409]);
    expect(await row(pendingA)).toMatchObject({ status: 'pending_approval', decided_by: null, approved_by_admin_id: null });
    expect(await auditCount(pendingA, 'payout.batch.approved')).toBe(0);
  });

  it('approve by the MAKER → PAYOUT_BATCH_SAME_PERSON', async () => {
    expect(await refusal(svc.approve(actor(maker), tenantA, pendingA))).toEqual(['PAYOUT_BATCH_SAME_PERSON', 409]);
    expect((await row(pendingA)).status).toBe('pending_approval');
  });

  it('return pending_approval with a reason → PAYOUT_BATCH_PLATFORM_CANNOT_DECIDE (the machine has no return edge); unchanged', async () => {
    expect(await refusal(svc.returnToMaker(actor(operator), tenantA, pendingA, REASON))).toEqual(['PAYOUT_BATCH_PLATFORM_CANNOT_DECIDE', 409]);
    expect(await row(pendingA)).toMatchObject({ status: 'pending_approval', returned_by_admin_id: null, return_reason: null });
    expect(await auditCount(pendingA, 'payout.batch.returned')).toBe(0);
  });

  it('return an OPEN batch → PAYOUT_BATCH_NOT_PENDING (it has no maker to return to)', async () => {
    expect(await refusal(svc.returnToMaker(actor(operator), tenantA, openA, REASON))).toEqual(['PAYOUT_BATCH_NOT_PENDING', 409]);
    expect((await row(openA)).status).toBe('open');
  });

  it('return with a SHORT reason → PAYOUT_BATCH_NOTE_TOO_SHORT (400): 19 characters refused, 20 passes the floor', async () => {
    expect(await refusal(svc.returnToMaker(actor(operator), tenantA, pendingA, 'x'.repeat(RETURN_REASON_MIN - 1))))
      .toEqual(['PAYOUT_BATCH_NOTE_TOO_SHORT', 400]);
    expect(await refusal(svc.returnToMaker(actor(operator), tenantA, pendingA, `   ${'y'.repeat(RETURN_REASON_MIN - 1)}   `)))
      .toEqual(['PAYOUT_BATCH_NOTE_TOO_SHORT', 400]);
    expect(await refusal(svc.returnToMaker(actor(operator), tenantA, pendingA, 'z'.repeat(RETURN_REASON_MIN))))
      .toEqual(['PAYOUT_BATCH_PLATFORM_CANNOT_DECIDE', 409]);
  });

  it('a CROSS-TENANT batch id → PAYOUT_BATCH_NOT_FOUND (404) / null, never the other tenant\'s row', async () => {
    const before = await row(pendingB);
    expect(await refusal(svc.approve(actor(operator), tenantA, pendingB))).toEqual(['PAYOUT_BATCH_NOT_FOUND', 404]);
    expect(await refusal(svc.returnToMaker(actor(operator), tenantA, pendingB, REASON))).toEqual(['PAYOUT_BATCH_NOT_FOUND', 404]);
    expect(await refusal(svc.runPreflight(actor(operator), tenantA, pendingB))).toEqual(['PAYOUT_BATCH_NOT_FOUND', 404]);
    expect(await svc.detail(actor(operator), tenantA, pendingB, { limit: 25 })).toBeNull();
    const list = await svc.list(actor(operator), { tenantId: tenantA, limit: 100 });
    expect(list.items.map((b) => b.id)).not.toContain(pendingB);
    expect(list.items.every((b) => b.tenantId === tenantA)).toBe(true);
    expect(await row(pendingB)).toEqual(before);
    expect(await auditCount(pendingB)).toBe(0);
    // …and its own tenant sees it (the refusal above is the tenant wall, not a missing row).
    expect((await svc.detail(actor(operator), tenantB, pendingB, { limit: 25 }))?.id).toBe(pendingB);
  });

  it('the detail and the list read inside the tenant: the decision panel explains (never a control); no tenant → tenantRequired', async () => {
    const d = await svc.detail(actor(operator), tenantA, pendingA, { limit: 25 });
    expect(d).toMatchObject({ id: pendingA, tenantId: tenantA, status: 'pending_approval', phase: 'awaiting_checker', preparedBy: maker,
      approval: { kind: 'platform_cannot_decide' } });
    expect((await svc.detail(actor(maker), tenantA, pendingA, { limit: 25 }))?.approval).toEqual({ kind: 'needs_other_operator' });
    expect((await svc.detail(actor(operator), tenantA, openA, { limit: 25 }))).toMatchObject({
      phase: 'unsigned_run', approval: { kind: 'not_pending', status: 'open' } });
    const ids = (await svc.list(actor(operator), { tenantId: tenantA, limit: 100 })).items.map((b) => b.id);
    expect(ids).toEqual(expect.arrayContaining([pendingA, openA]));
    const none = await svc.list(actor(operator), { limit: 100 });
    expect([none.tenantRequired, none.items.length]).toEqual([true, 0]);
  });

  it('the one batch write left — the preflight record — is tenant-scoped and audited with the operator AND the tenant', async () => {
    await svc.runPreflight(actor(operator), tenantA, pendingA);
    expect((await row(pendingA)).preflight_at).not.toBeNull();
    const a = (await inspect.query(
      `SELECT actor_user_id, new_value FROM audit_log WHERE entity_id=$1 AND action='payout.batch.preflight'`, [pendingA])).rows;
    expect(a).toHaveLength(1);
    expect(a[0].actor_user_id).toBe(operator);
    expect(a[0].new_value).toMatchObject({ tenantId: tenantA, checked: 0 });
  });
});
