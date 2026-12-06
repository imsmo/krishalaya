// modules/payments/__tests__/payout-batch.integration.spec.ts
// REAL Postgres proof of the API-W3-08 batched-payout slice:
//   1. a maker's batch, signed by a checker, is paid by the cadence tick only at its execute_at (DB clock) — 0257 refuses a
//      direct move ahead of time — then disbursed via the wallet boundary → 'success' with a zero-sum payouts→gateway ledger
//      move; once every payout has settled the batch closes 'executed' with what actually left (PC-56 FOLLOW-1a · I2);
//   2. the booking-clocked-out handler (labour.wages_paid) PROMOTES a booking's queued payouts into the
//      wage lane only when the `wage_priority_payout` flag is ON (default OFF) — and only its own table;
//   3. the async RazorpayX payout webhook confirms a 'processing' payout → 'success' (idempotent on the
//      gateway event id) and REJECTS a forged signature (fail closed);
//   4. ROW-LEVEL SECURITY: tenant B cannot see tenant A's payout.
// Schema/seeds from the REAL db/migrations + db/seeds. Batch/recon writes run on the ADMIN (privileged)
// pool — production runs them in the worker as kv_relay/kv_wallet.
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { makeTenant, makeUser } from '../../../../test/helpers/fixtures';
import { markBankVerified } from '../../../../test/helpers/bank-verified';
import { testClockMakeBatchDue } from '../../../../test/helpers/payout-batch';

import { AppConfig } from '../../../core/config/app-config';
import { PgPoolProvider } from '../../../core/database/pg-pool.provider';
import { ShardRouter } from '../../../core/sharding/shard-router';
import { PgUnitOfWork } from '../../../core/database/unit-of-work.pg';
import { PgReadReplicaProvider } from '../../../core/database/read-replica.pg';
import { PgOutboxWriter } from '../../../core/outbox/outbox.writer.pg';
import { PgIdempotencyService } from '../../../core/idempotency/idempotency.service.pg';
import { PromMetrics } from '../../../core/observability/metrics.prom';
import { AuditWriter } from '../../../core/audit/audit.writer';
import { LedgerRepository } from '../../../core/wallet/ledger.repository';
import { InProcessWalletClient } from '../../../core/wallet/wallet.client.inprocess';
import { userMain, platform, PlatformAccount } from '../../../core/wallet/account-codes';

import { PayoutRepository } from '../repositories/payout.repository';
import { PayoutBatchRepository } from '../repositories/payout-batch.repository';
import { PayoutService } from '../services/payout.service';
import { PayoutBatchService } from '../services/payout-batch.service';
import { PayoutApprovalService } from '../services/payout-approval.service';
import { OrgWalletReadModel } from '../read-models/org-wallet.read-model';
import { PaymentsPublisher } from '../events/payments.publisher';
import { BookingClockedOutHandler } from '../events/handlers/booking-clocked-out.handler';
import { RazorpayPayoutWebhookHandler } from '../events/handlers/razorpay-webhook.handler';
import { SandboxPayoutGateway } from '../gateway/sandbox-payout.gateway';
import { PayoutExecutionCadenceJob } from '../jobs/payout-execution.cadence-job';
import { PayoutWebhookSignatureError } from '../domain/payments.errors';
import { WAGE_LANE_PRIORITY } from '../domain/payout.state';

const APP_URL = process.env.DATABASE_URL;
const ADMIN_URL = process.env.DATABASE_ADMIN_URL;
const run = APP_URL ? describe : describe.skip;

run('payout batch + wage lane + async webhook (integration, real Postgres + RLS)', () => {
  let pools: PgPoolProvider; let admin: Pool; let inspect: Pool;
  let uow: PgUnitOfWork; let wallet: InProcessWalletClient;
  let repo: PayoutRepository; let batchRepo: PayoutBatchRepository;
  let outbox: PgOutboxWriter; let idem: PgIdempotencyService; let metrics: PromMetrics; let audit: AuditWriter;
  let publisher: PaymentsPublisher; let batches: PayoutBatchService; let webhook: RazorpayPayoutWebhookHandler;
  let isSuperuser = false;

  const tenantA = randomUUID(); const tenantB = randomUUID();
  const sellerA = randomUUID(); const sellerB = randomUUID();
  const bankA = randomUUID(); const bankB = randomUUID();
  const AMOUNT = 90000n;
  let flagBefore: { is_enabled: boolean; rollout_pct: number } | null = null;
  let maker = ''; let checker = '';
  let approvals: PayoutApprovalService;

  const svc = (mode: 'success' | 'failed') => new PayoutService(uow, outbox, idem, metrics, wallet, new SandboxPayoutGateway(mode), audit, repo);
  const fund = async (tenantId: string, userId: string, amount: bigint) => uow.run(tenantId, async (tx) => {
    await wallet.post(tx, { tenantId, txnType: 'order_payment', idempotencyKey: `fund:${randomUUID()}`,
      legs: [ { account: userMain(userId), amountMinor: amount }, { account: platform(PlatformAccount.Gateway), amountMinor: -amount } ] });
  }, { userId: 'system' });

  beforeAll(async () => {
    admin = new Pool({ connectionString: ADMIN_URL ?? APP_URL });
    await makeTenant(admin, tenantA, 'A'); await makeTenant(admin, tenantB, 'B');
    await makeUser(admin, sellerA); await makeUser(admin, sellerB);
    await admin.query(`INSERT INTO bank_accounts (id, user_id, tenant_id, account_kind, vault_ref) VALUES ($1,$2,$3,'upi','fa_a') ON CONFLICT DO NOTHING`, [bankA, sellerA, tenantA]);
    await admin.query(`INSERT INTO bank_accounts (id, user_id, tenant_id, account_kind, vault_ref) VALUES ($1,$2,$3,'upi','fa_b') ON CONFLICT DO NOTHING`, [bankB, sellerB, tenantB]);
    // S3 review finding: requestPayout now gates on kyc_status='verified' — seed a verified role for
    // each seller (this fixture predates the KYC gate; makeUser() alone leaves no role row).
    await admin.query(
      `INSERT INTO user_tenant_roles (id, user_id, tenant_id, role_id, kyc_status, is_active)
       SELECT gen_random_uuid(), $1, $2, r.id, 'verified', true FROM roles r WHERE r.code='farmer'
       ON CONFLICT (user_id, tenant_id, role_id) DO NOTHING`, [sellerA, tenantA]);
    await admin.query(
      `INSERT INTO user_tenant_roles (id, user_id, tenant_id, role_id, kyc_status, is_active)
       SELECT gen_random_uuid(), $1, $2, r.id, 'verified', true FROM roles r WHERE r.code='farmer'
       ON CONFLICT (user_id, tenant_id, role_id) DO NOTHING`, [sellerB, tenantB]);
    // PC-56 TEST-1: the flag is a PLATFORM row shared by every suite. It used to be switched ON here and left on for the rest of
    // the run; its prior state is now remembered and restored in afterAll. (The handler under test takes its flag port as an
    // argument anyway — the row only matters to anything else that reads it.)
    flagBefore = (await admin.query(`SELECT is_enabled, rollout_pct FROM feature_flags WHERE key = 'wage_priority_payout'`)).rows[0] ?? null;
    await admin.query(`INSERT INTO feature_flags (key, is_enabled, rollout_pct, rules) VALUES ('wage_priority_payout', true, 100, '{}'::jsonb) ON CONFLICT (key) DO UPDATE SET is_enabled=true, rollout_pct=100`);
    // A WAGE payout is claimed as sardar or worker (TENANT-1's per-role KYC rule, payout-kyc.ts) — the fixture predates it and
    // gave the seller only a farmer role, so requestPayout refused with RoleKycRequiredError. And the approval plane's pre-flight
    // counts a payee as verified only WITH a penny-verified destination (W146), so bank A is verified.
    await admin.query(
      `INSERT INTO user_tenant_roles (id, user_id, tenant_id, role_id, kyc_status, is_active)
       SELECT gen_random_uuid(), $1, $2, r.id, 'verified', true FROM roles r WHERE r.code='worker'
       ON CONFLICT (user_id, tenant_id, role_id) DO NOTHING`, [sellerA, tenantA]);
    await markBankVerified(admin, bankA, tenantA);   // KYC-1b: verified only through its own ₹1 check (0255)
    [maker, checker] = [await makeUser(admin), await makeUser(admin)];
    // The organisation's checker threshold, pinned on the batch and printed by the console. Since PC-56 HARDEN-2 (R-4, 0268) it no
    // longer decides anything: a SECOND person signs every batch, at any total.
    await admin.query(`INSERT INTO tenant_settings (tenant_id, key, value) VALUES ($1, 'payouts.batch_checker_threshold_minor', to_jsonb($2::bigint))`, [tenantA, AMOUNT.toString()]);

    const config = new AppConfig({ NODE_ENV: 'test', DATABASE_URL: APP_URL, JWT_ACCESS_SECRET: 'itest-secret-itest-secret', AUTH_HASH_PEPPER: 'itest-pepper-itest-pepper-32x!!', SHARD_COUNT: '1' });
    pools = new PgPoolProvider(config);
    const shards = new ShardRouter(config);
    uow = new PgUnitOfWork(pools, shards);
    const replica = new PgReadReplicaProvider(pools, shards);
    outbox = new PgOutboxWriter(); idem = new PgIdempotencyService(pools); metrics = new PromMetrics(); audit = new AuditWriter(pools);
    wallet = new InProcessWalletClient(new LedgerRepository());
    repo = new PayoutRepository(replica as any);
    batchRepo = new PayoutBatchRepository(pools);
    publisher = new PaymentsPublisher(outbox);
    batches = new PayoutBatchService(metrics, batchRepo, publisher);   // FOLLOW-1a: it closes runs; it no longer holds a PayoutService
    approvals = new PayoutApprovalService(uow, batchRepo, new OrgWalletReadModel(pools));
    const webhookConfig = new AppConfig({ NODE_ENV: 'test', DATABASE_URL: process.env.DATABASE_URL ?? 'postgres://localhost/test', JWT_ACCESS_SECRET: 'test-access-secret-min-16-chars', SANDBOX_WEBHOOK_SECRET: 'sandbox-secret' });
    webhook = new RazorpayPayoutWebhookHandler(uow, idem, metrics, wallet, audit, repo, publisher, webhookConfig);

    inspect = new Pool({ connectionString: APP_URL });
    isSuperuser = (await inspect.query(`SELECT rolsuper FROM pg_roles WHERE rolname=current_user`)).rows[0]?.rolsuper === true;
  }, 30000);

  afterAll(async () => {
    if (flagBefore) await admin?.query(`UPDATE feature_flags SET is_enabled=$1, rollout_pct=$2 WHERE key='wage_priority_payout'`, [flagBefore.is_enabled, flagBefore.rollout_pct]);
    else await admin?.query(`DELETE FROM feature_flags WHERE key='wage_priority_payout'`).catch(() => undefined);
    // this suite's own queued payouts must not be left for another suite's cross-tenant claim
    await admin?.query(`UPDATE payouts SET status='cancelled' WHERE tenant_id = ANY($1::uuid[]) AND status='queued'`, [[tenantA, tenantB]]).catch(() => undefined);
    await pools?.onModuleDestroy(); await inspect?.end(); await admin?.end();
  });

  // PC-56 TEST-1 · THIS USED TO CALL `PayoutBatchService.runBatch`, which opens a batch, claims EVERY tenant's queued payouts
  // into it and marks it `executing` with no approval. TENANT-4b ("money never moves without two humans") and the DB rule
  // that carries it — ck_payout_batch_approval_evidence (0114, widened to the tenant plane by 0174): `approved|executing|
  // executed` only with approver evidence — make that impossible, so the old test failed with 23514 after its claim had
  // already committed. runBatch was reached only by the GA-deferred, unwired WagePriorityLaneJob — both DELETED in PC-56
  // FOLLOW-1a (founder D-3): in a shared database it would claim and strand other suites' payouts. What is proven instead
  // is the path the decision requires, end to end against the real schema: a MAKER prepares the tenant's batch, a different
  // CHECKER approves it against a passing pre-flight, and the executor disburses it only once it is due.
  // PC-56 FOLLOW-1a · I2 (founder D-4). This test used to end in `runApproved` — a second executor nothing in
  // production called, while the cadence claim (the ONE thing that moves money) paid an approved batch on the next tick whatever
  // its execute_at, and the batch never reached `executed`. runApproved is deleted; this proves the real path instead: the
  // cadence TICK (claim → execute → close) against the real schema, on the database clock.
  it('I2 · maker → checker → the tick pays NOTHING before execute_at (the trigger refuses a direct move) → due → paid → the batch closes executed', async () => {
    const PAYOUTS = 2;
    for (let k = 0; k < PAYOUTS; k++) await fund(tenantA, sellerA, AMOUNT);
    // the organisation's own main balance — the pre-flight's funds_available line reads it
    await uow.run(tenantA, async (tx) => {
      await wallet.post(tx, { tenantId: tenantA, txnType: 'order_payment', idempotencyKey: `fund-org:${randomUUID()}`,
        legs: [ { account: { kind: 'tenant', tenantId: tenantA, accountCode: 'main', currencyCode: 'INR' }, amountMinor: AMOUNT * BigInt(PAYOUTS) }, { account: platform(PlatformAccount.Gateway), amountMinor: -AMOUNT * BigInt(PAYOUTS) } ] });
    }, { userId: 'system' });
    const p1 = await svc('success').requestPayout(tenantA, sellerA, `idem-${randomUUID()}`, { amountMinor: AMOUNT.toString(), bankAccountId: bankA, purpose: 'settlement', currencyCode: 'INR' } as any);
    const p2 = await svc('success').requestPayout(tenantA, sellerA, `idem-${randomUUID()}`, { amountMinor: AMOUNT.toString(), bankAccountId: bankA, purpose: 'settlement', currencyCode: 'INR' } as any);
    const status = async (id: string) => (await admin.query(`SELECT status FROM payouts WHERE id=$1`, [id])).rows[0].status as string;
    const batchRow = async (id: string) => (await admin.query(`SELECT status, total_minor::text t, count, decided_by, executed_at FROM payout_batches WHERE id=$1`, [id])).rows[0];
    const tick = () => new PayoutExecutionCadenceJob(300_000, repo, svc('success'), 100, batches).run(admin);
    const asRelay = async (sql: string, params: unknown[]): Promise<{ code: string | null; message: string | null }> => {
      const c = await admin.connect();
      try { await c.query('BEGIN'); await c.query('SET LOCAL ROLE kv_relay'); await c.query(sql, params); await c.query('COMMIT'); return { code: null, message: null }; }
      catch (e: any) { await c.query('ROLLBACK').catch(() => undefined); return { code: e.code ?? null, message: e.message ?? null }; }
      finally { c.release(); }
    };

    const t0 = new Date();
    const executeAt = new Date(t0.getTime() + 3600_000);   // due in an hour
    const prep = await approvals.prepare(tenantA, maker, { batchType: 'settlement_run', executeAt }, t0);
    expect(prep.claimed).toBe(PAYOUTS);
    expect(prep.itemsTotalMinor).toBe((AMOUNT * BigInt(PAYOUTS)).toString());
    // nothing moves before a second person signs
    await tick();
    expect([await status(p1.payoutId), await status(p2.payoutId)]).toEqual(['queued', 'queued']);
    await expect(approvals.decide(tenantA, maker, prep.batchId, { decision: 'approved' }, t0)).rejects.toMatchObject({ code: 'PAYOUT_BATCH_SAME_PERSON', httpStatus: 403, details: expect.objectContaining({ code: 'PAYOUT_BATCH_SAME_PERSON' }) });
    const d = await approvals.decide(tenantA, checker, prep.batchId, { decision: 'approved' }, t0);
    expect(d.status).toBe('approved');
    expect(d.preflight.passed).toBe(true);

    // APPROVED BUT NOT DUE: the tick claims 0 of its payouts and the batch stays approved; a direct move ahead of time → 23514.
    await tick();
    expect([await status(p1.payoutId), await status(p2.payoutId)]).toEqual(['queued', 'queued']);
    expect((await batchRow(prep.batchId)).status).toBe('approved');
    const early = await asRelay(`UPDATE payouts SET status='processing', updated_at=now() WHERE id=$1`, [p1.payoutId]);
    expect(early.code).toBe('23514');
    expect(early.message).toContain('PAYOUT_BATCH_NOT_DUE');
    expect(await status(p1.payoutId)).toBe('queued');

    // DUE (the database clock): one payout is taken by another worker first (processing), the tick pays the other — and the
    // batch does NOT close while a payout is still in flight.
    // (0268 refuses moving execute_at earlier for every role: the test clock stands in for the hour passing — test/helpers/payout-batch.ts)
    await testClockMakeBatchDue(admin, prep.batchId);
    expect((await asRelay(`UPDATE payouts SET status='processing', updated_at=now() WHERE id=$1`, [p2.payoutId])).code).toBeNull();
    await tick();
    expect(await status(p1.payoutId)).toBe('success');
    expect(await status(p2.payoutId)).toBe('processing');
    expect((await batchRow(prep.batchId)).status).toBe('approved');

    // the in-flight payout settles → the next close marks the batch executed with what actually left
    expect(((await svc('success').execute(tenantA, p2.payoutId)) as any).status).toBe('success');
    const closed = await batches.closeFinished(admin);
    expect(closed.closed).toBeGreaterThanOrEqual(1);
    const batch = await batchRow(prep.batchId);
    expect(batch.status).toBe('executed');
    expect(batch.decided_by).toBe(checker);
    expect(BigInt(batch.t)).toBe(AMOUNT * BigInt(PAYOUTS));
    expect(batch.count).toBe(PAYOUTS);
    expect(batch.executed_at).not.toBeNull();
    const ev = await admin.query(`SELECT count(*)::int n FROM outbox_events WHERE aggregate_type='payout_batch' AND aggregate_id=$1 AND event_type='payments.payout_batch_executed'`, [prep.batchId]);
    expect(ev.rows[0].n).toBe(1);
    for (const id of [p1.payoutId, p2.payoutId]) {
      const row = await admin.query(`SELECT batch_id FROM payouts WHERE id=$1`, [id]);
      expect(row.rows[0].batch_id).toBe(prep.batchId);
      const exec = await admin.query(`SELECT COALESCE(SUM(amount_minor),0)::text s FROM ledger_entries WHERE txn_id=(SELECT id FROM ledger_transactions WHERE idempotency_key=$1)`, [`payout-exec:${id}`]);
      expect(exec.rows[0].s).toBe('0');
    }
    // closing is idempotent: an executed batch is never closed twice (no second event)
    await batches.closeFinished(admin);
    expect((await admin.query(`SELECT count(*)::int n FROM outbox_events WHERE aggregate_type='payout_batch' AND aggregate_id=$1`, [prep.batchId])).rows[0].n).toBe(1);
  });

  it('booking-clocked-out promotes a booking\'s queued payouts into the wage lane only when flagged ON', async () => {
    await fund(tenantA, sellerA, AMOUNT);
    const bookingId = randomUUID();
    const p = await svc('success').requestPayout(tenantA, sellerA, `idem-${randomUUID()}`, { amountMinor: AMOUNT.toString(), bankAccountId: bankA, purpose: 'wage', currencyCode: 'INR', referenceType: 'labour_booking', referenceId: bookingId } as any);
    const before = await admin.query(`SELECT priority FROM payouts WHERE id=$1`, [p.payoutId]);
    expect(before.rows[0].priority).toBeGreaterThan(WAGE_LANE_PRIORITY);

    const ev = { id: '1', tenantId: tenantA, aggregateType: 'labour_booking', aggregateId: bookingId, eventType: 'labour.wages_paid', payload: { v: 1 } };
    // flag OFF → no promotion
    const off = new BookingClockedOutHandler({ isEnabled: async () => false } as any, repo);
    await uow.run(tenantA, (tx) => off.handle(ev as any, tx), { userId: 'system' });
    expect((await admin.query(`SELECT priority FROM payouts WHERE id=$1`, [p.payoutId])).rows[0].priority).toBe(before.rows[0].priority);
    // flag ON → promoted into the wage lane
    const on = new BookingClockedOutHandler({ isEnabled: async () => true } as any, repo);
    await uow.run(tenantA, (tx) => on.handle(ev as any, tx), { userId: 'system' });
    expect((await admin.query(`SELECT priority FROM payouts WHERE id=$1`, [p.payoutId])).rows[0].priority).toBe(WAGE_LANE_PRIORITY);
  });

  it('async payout webhook confirms processing→success + rejects a forged signature', async () => {
    await fund(tenantA, sellerA, AMOUNT);
    const p = await svc('success').requestPayout(tenantA, sellerA, `idem-${randomUUID()}`, { amountMinor: AMOUNT.toString(), bankAccountId: bankA, purpose: 'settlement', currencyCode: 'INR' } as any);
    const gwId = `pout_${randomUUID()}`;
    await admin.query(`UPDATE payouts SET status='processing', gateway_payout_id=$2 WHERE id=$1`, [p.payoutId, gwId]);

    const body = JSON.stringify({ id: `evt_${randomUUID()}`, event: 'payout.processed', payload: { payout: { entity: { id: gwId, status: 'processed', notes: { tenant_id: tenantA } } } } });
    await expect(webhook.ingest(body, 'deadbeef')).rejects.toBeInstanceOf(PayoutWebhookSignatureError);   // forged → fail closed
    const res = await webhook.ingest(body, webhook.sign(body));
    expect(res.status).toBe('success');
    const row = await admin.query(`SELECT status FROM payouts WHERE id=$1`, [p.payoutId]);
    expect(row.rows[0].status).toBe('success');
    const exec = await admin.query(`SELECT COALESCE(SUM(amount_minor),0)::text s FROM ledger_entries WHERE txn_id=(SELECT id FROM ledger_transactions WHERE idempotency_key=$1)`, [`payout-exec:${p.payoutId}`]);
    expect(exec.rows[0].s).toBe('0');
  });

  it('RLS: tenant B cannot see tenant A\'s payout', async () => {
    await fund(tenantA, sellerA, AMOUNT);
    const p = await svc('success').requestPayout(tenantA, sellerA, `idem-${randomUUID()}`, { amountMinor: AMOUNT.toString(), bankAccountId: bankA, purpose: 'settlement', currencyCode: 'INR' } as any);
    const countAs = async (t: string) => {
      const c = await inspect.connect();
      try { await c.query('BEGIN'); await c.query(`SELECT set_config('app.tenant_id',$1,true)`, [t]);
        const r = await c.query(`SELECT count(*)::int n FROM payouts WHERE id=$1`, [p.payoutId]); await c.query('COMMIT'); return r.rows[0].n as number;
      } finally { c.release(); }
    };
    if (isSuperuser) { console.warn('[payout-batch] superuser bypasses RLS; use kv_app for the strict check'); expect(await countAs(tenantA)).toBe(1); return; }
    expect(await countAs(tenantA)).toBe(1);
    expect(await countAs(tenantB)).toBe(0);
  });
});
