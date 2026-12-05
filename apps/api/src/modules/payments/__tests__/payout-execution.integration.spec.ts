// modules/payments/__tests__/payout-execution.integration.spec.ts
// REAL proof of money-OUT completion + ledger reconciliation against a live Postgres:
//   1. a seller has wallet funds; requestPayout reserves them (wallet → platform payouts), queued;
//   2. the PayoutExecutionJob claims it (→processing) and disburses via the sandbox gateway →
//      'success', with a zero-sum payouts→gateway ledger move;
//   3. a SECOND payout that the gateway DEFINITIVELY rejects is REVERSED — the reserved funds are
//      returned to the seller's wallet (status 'reversed');
//   4. ReconciliationService confirms the ledger is zero-sum + balances match; an injected
//      imbalance is detected (mismatch) — proving the safety net actually fires.
//   5. PC-56 FOLLOW-1a · I1 — THE ₹1 GATE ON A MEMBER'S OWN WITHDRAWAL (founder D-1/D-2). Until this wave test 1 paid
//      `success` to a bank account inserted with no ₹1 check at all — the survey's live proof of F-1 (run D). The fixture
//      now walks the legal path (test/helpers/bank-verified.ts, KYC-1b), and I1 proves the refusal beside it: by name at
//      request with no ledger row and the wallet untouched; quietly at the claim; 23514 from 0257's trigger on a direct
//      kv_relay UPDATE; and — when an account stops being verified after its payout was claimed — failed and reversed.
// Schema/seeds from the REAL db/migrations + db/seeds. The job/recon run on the ADMIN (privileged)
// pool — production runs them in the worker as kv_relay/kv_wallet.
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { makeTenant, makeUser } from '../../../../test/helpers/fixtures';
import { markBankVerified } from '../../../../test/helpers/bank-verified';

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
import { ReconciliationService } from '../../../core/wallet/reconciliation.service';
import { userMain, platform, PlatformAccount } from '../../../core/wallet/account-codes';
import { TxContext } from '../../../core/database/unit-of-work';

import { PayoutRepository } from '../repositories/payout.repository';
import { PayoutService } from '../services/payout.service';
import { PayoutExecutionJob } from '../jobs/payout-execution.job';
import { PayoutExecutionCadenceJob } from '../jobs/payout-execution.cadence-job';
import { SandboxPayoutGateway } from '../gateway/sandbox-payout.gateway';
import { BankAccountNotVerifiedError } from '../domain/payments.errors';

const APP_URL = process.env.DATABASE_URL;
const ADMIN_URL = process.env.DATABASE_ADMIN_URL;
const run = APP_URL ? describe : describe.skip;

run('payout execution + reconciliation (integration, real Postgres)', () => {
  let pools: PgPoolProvider;
  let admin: Pool;
  let uow: PgUnitOfWork;
  let wallet: InProcessWalletClient;
  let repo: PayoutRepository;
  let outbox: PgOutboxWriter; let idem: PgIdempotencyService; let metrics: PromMetrics; let audit: AuditWriter;
  let recon: ReconciliationService;

  const tenantA = randomUUID();
  const seller = randomUUID();
  const bankAccountId = randomUUID();
  const AMOUNT = 120000n;

  const sysTx = (): TxContext => ({ query: (sql, params) => admin.query(sql, params as any) as any, tenantId: '', userId: 'system' });
  const sellerBal = async () => BigInt((await admin.query(`SELECT COALESCE(cached_balance_minor,0) b FROM wallet_accounts WHERE owner_kind='user' AND owner_user_id=$1 AND account_code='main'`, [seller])).rows[0]?.b ?? '0');

  // credit the seller's wallet with funds to withdraw (balanced: gateway −X, seller +X)
  const fundSeller = async (amount: bigint) => {
    await uow.run(tenantA, async (tx) => {
      await wallet.post(tx, { tenantId: tenantA, txnType: 'order_payment', idempotencyKey: `fund:${randomUUID()}`,
        legs: [ { account: userMain(seller), amountMinor: amount }, { account: platform(PlatformAccount.Gateway), amountMinor: -amount } ] });
    }, { userId: 'system' });
  };
  const svc = (mode: 'success' | 'failed') => new PayoutService(uow, outbox, idem, metrics, wallet, new SandboxPayoutGateway(mode), audit, repo);

  beforeAll(async () => {
    admin = new Pool({ connectionString: ADMIN_URL ?? APP_URL });
    await makeTenant(admin, tenantA, 'A'); await makeUser(admin, seller);
    // PC-56 FOLLOW-1a: a BANK account that passed its own ₹1 check (the only legal path, KYC-1b's helper). This used to be a UPI
    // row with no check at all, paid `success` by test 1 — which is the defect, proven. A UPI id has no ₹1 check (VPA
    // validation is a later wave), so it can never be a payout destination today (D-2; I1 proves the refusal).
    await admin.query(`INSERT INTO bank_accounts (id, user_id, tenant_id, account_kind, account_last4, ifsc, holder_name, vault_ref) VALUES ($1,$2,$3,'bank','4417','TEST0000001','Seller','fa_seller') ON CONFLICT DO NOTHING`, [bankAccountId, seller, tenantA]);
    await markBankVerified(admin, bankAccountId, tenantA);
    // S3 review finding: requestPayout now gates on kyc_status='verified' — seed a verified role for
    // the seller (this fixture predates KV-BL-0xx/the KYC gate; makeUser() alone leaves no role row).
    await admin.query(
      `INSERT INTO user_tenant_roles (id, user_id, tenant_id, role_id, kyc_status, is_active)
       SELECT gen_random_uuid(), $1, $2, r.id, 'verified', true FROM roles r WHERE r.code='farmer'
       ON CONFLICT (user_id, tenant_id, role_id) DO NOTHING`, [seller, tenantA]);

    const config = new AppConfig({ NODE_ENV: 'test', DATABASE_URL: APP_URL, JWT_ACCESS_SECRET: 'itest-secret-itest-secret', AUTH_HASH_PEPPER: 'itest-pepper-itest-pepper-32x!!', SHARD_COUNT: '1' });
    pools = new PgPoolProvider(config);
    const shards = new ShardRouter(config);
    uow = new PgUnitOfWork(pools, shards);
    const replica = new PgReadReplicaProvider(pools, shards);
    outbox = new PgOutboxWriter(); idem = new PgIdempotencyService(pools); metrics = new PromMetrics(); audit = new AuditWriter(pools);
    wallet = new InProcessWalletClient(new LedgerRepository());
    repo = new PayoutRepository(replica as any);
    recon = new ReconciliationService();
  }, 30000);

  afterAll(async () => { await pools?.onModuleDestroy(); await admin?.end(); });

  it('queued payout → job executes → success + zero-sum payouts→gateway ledger move', async () => {
    await fundSeller(AMOUNT);
    expect(await sellerBal()).toBe(AMOUNT);
    const res = await svc('success').requestPayout(tenantA, seller, `idem-${randomUUID()}`, { amountMinor: AMOUNT.toString(), bankAccountId, purpose: 'settlement', currencyCode: 'INR' } as any);
    expect(await sellerBal()).toBe(0n);              // reserved out of the wallet

    const job = new PayoutExecutionJob(admin, repo, svc('success'));
    const out = await job.run(50);
    expect(out.claimed).toBeGreaterThanOrEqual(1);

    const row = await admin.query(`SELECT status FROM payouts WHERE id=$1`, [res.payoutId]);
    expect(row.rows[0].status).toBe('success');
    const exec = await admin.query(`SELECT COALESCE(SUM(amount_minor),0)::text s FROM ledger_entries WHERE txn_id=(SELECT id FROM ledger_transactions WHERE idempotency_key=$1)`, [`payout-exec:${res.payoutId}`]);
    expect(exec.rows[0].s).toBe('0');                // the disbursement ledger txn is balanced
  });

  it('a gateway-rejected payout is REVERSED → reserved funds returned to the seller', async () => {
    await fundSeller(AMOUNT);
    const before = await sellerBal();
    const res = await svc('failed').requestPayout(tenantA, seller, `idem-${randomUUID()}`, { amountMinor: AMOUNT.toString(), bankAccountId, purpose: 'settlement', currencyCode: 'INR' } as any);
    expect(await sellerBal()).toBe(before - AMOUNT);  // reserved
    await svc('failed').execute(tenantA, res.payoutId);
    const row = await admin.query(`SELECT status FROM payouts WHERE id=$1`, [res.payoutId]);
    expect(row.rows[0].status).toBe('reversed');
    expect(await sellerBal()).toBe(before);           // funds returned — no money lost
  });

  // ── PC-56 FOLLOW-1a · I1 ─────────────────────────────────────────────────────────────────────────────────────────────
  describe('I1 · the ₹1 gate on a member\'s own withdrawal (D-1, D-2)', () => {
    const newBank = async (kind: 'bank' | 'upi', verified: boolean): Promise<string> => {
      const id = randomUUID();
      if (kind === 'bank') await admin.query(`INSERT INTO bank_accounts (id, user_id, tenant_id, account_kind, account_last4, ifsc, holder_name, vault_ref) VALUES ($1,$2,$3,'bank','1203','TEST0000002','Seller',$4)`, [id, seller, tenantA, `fa_${id.slice(0, 8)}`]);
      else await admin.query(`INSERT INTO bank_accounts (id, user_id, tenant_id, account_kind, upi_id, vault_ref) VALUES ($1,$2,$3,'upi','seller.test@upi',$4)`, [id, seller, tenantA, `fa_${id.slice(0, 8)}`]);
      if (verified) await markBankVerified(admin, id, tenantA);
      return id;
    };
    const ledgerTxns = async () => Number((await admin.query(`SELECT count(*)::int n FROM ledger_transactions WHERE tenant_id=$1`, [tenantA])).rows[0].n);
    const payoutsTo = async (bank: string) => Number((await admin.query(`SELECT count(*)::int n FROM payouts WHERE bank_account_id=$1`, [bank])).rows[0].n);
    const request = (bank: string) => svc('success').requestPayout(tenantA, seller, `idem-${randomUUID()}`, { amountMinor: AMOUNT.toString(), bankAccountId: bank, purpose: 'settlement', currencyCode: 'INR' } as any);
    /** A direct UPDATE run AS kv_relay (the claim role) — the trigger, not the service, is what answers. */
    const asRelay = async (sql: string, params: unknown[]): Promise<{ code: string | null; message: string | null }> => {
      const c = await admin.connect();
      try {
        await c.query('BEGIN'); await c.query('SET LOCAL ROLE kv_relay');
        await c.query(sql, params); await c.query('COMMIT'); return { code: null, message: null };
      } catch (e: any) { await c.query('ROLLBACK').catch(() => undefined); return { code: e.code ?? null, message: e.message ?? null }; }
      finally { c.release(); }
    };
    const unverify = (bank: string) => admin.query(`UPDATE bank_accounts SET penny_verified_at=NULL, penny_name_result=NULL WHERE id=$1`, [bank]);   // clearing is never blocked (0255)

    it('a bank account with no ₹1 check → BANK_ACCOUNT_NOT_VERIFIED by name; 0 ledger txns, wallet unchanged, no payout row', async () => {
      await fundSeller(AMOUNT);
      const bank = await newBank('bank', false);
      const [bal, txns] = [await sellerBal(), await ledgerTxns()];
      const err = await request(bank).catch((e) => e);
      expect(err).toBeInstanceOf(BankAccountNotVerifiedError);
      expect(err).toMatchObject({ code: 'BANK_ACCOUNT_NOT_VERIFIED', httpStatus: 409, details: { bankAccountId: bank, reason: 'not_verified' } });
      expect(await ledgerTxns()).toBe(txns);
      expect(await sellerBal()).toBe(bal);
      expect(await payoutsTo(bank)).toBe(0);
    });

    it('no purpose is exempt: a UPI destination (no ₹1 check exists for it yet) is refused the same way (D-2)', async () => {
      const bank = await newBank('upi', false);
      const bal = await sellerBal();
      await expect(request(bank)).rejects.toMatchObject({ code: 'BANK_ACCOUNT_NOT_VERIFIED', details: { reason: 'not_verified' } });
      expect(await sellerBal()).toBe(bal);
      expect(await payoutsTo(bank)).toBe(0);
    });

    it('an erased (soft-deleted) account keeps its penny columns and is still refused, as inactive', async () => {
      const bank = await newBank('bank', true);
      await admin.query(`UPDATE bank_accounts SET deleted_at = now() WHERE id=$1`, [bank]);
      await expect(request(bank)).rejects.toMatchObject({ code: 'BANK_ACCOUNT_NOT_VERIFIED', details: { reason: 'inactive' } });
      expect(await payoutsTo(bank)).toBe(0);
    });

    it('through bank-verified.ts → queued → the cadence tick → success', async () => {
      await fundSeller(AMOUNT);
      const bank = await newBank('bank', true);
      const res = await request(bank);
      expect(res.status).toBe('queued');
      await new PayoutExecutionCadenceJob(300_000, repo, svc('success'), 50).run(admin);
      expect((await admin.query(`SELECT status FROM payouts WHERE id=$1`, [res.payoutId])).rows[0].status).toBe('success');
    });

    it('a queued payout whose account is no longer verified: the claim skips it quietly, and a direct kv_relay UPDATE → 23514', async () => {
      await fundSeller(AMOUNT);
      const bank = await newBank('bank', true);
      const res = await request(bank);
      await unverify(bank);
      const claimed = await new PayoutExecutionJob(admin, repo, svc('success')).run(50);
      expect(claimed).toBeDefined();
      expect((await admin.query(`SELECT status FROM payouts WHERE id=$1`, [res.payoutId])).rows[0].status).toBe('queued');   // skipped, money still reserved
      const r = await asRelay(`UPDATE payouts SET status='processing', updated_at=now() WHERE id=$1`, [res.payoutId]);
      expect(r.code).toBe('23514');
      expect(r.message).toContain('PAYOUT_DESTINATION_NOT_VERIFIED');
      expect((await admin.query(`SELECT status FROM payouts WHERE id=$1`, [res.payoutId])).rows[0].status).toBe('queued');
      // and cancelling it (which RETURNS money) is never blocked by the destination rule
      expect((await asRelay(`UPDATE payouts SET status='cancelled', updated_at=now() WHERE id=$1`, [res.payoutId])).code).toBeNull();
    });

    // Lead QA (mutant L2 survived without this): the DATABASE's own answer for an ERASED account. DPDP erasure keeps the penny
    // columns, so only `deleted_at` says the account is gone — the claim and the trigger must read it, not just the service.
    it('a queued payout whose account is then ERASED (penny columns kept): the claim skips it, and a direct kv_relay UPDATE → 23514', async () => {
      await fundSeller(AMOUNT);
      const bank = await newBank('bank', true);
      const res = await request(bank);
      await admin.query(`UPDATE bank_accounts SET deleted_at = now() WHERE id=$1`, [bank]);
      await new PayoutExecutionJob(admin, repo, svc('success')).run(50);
      expect((await admin.query(`SELECT status FROM payouts WHERE id=$1`, [res.payoutId])).rows[0].status).toBe('queued');
      const r = await asRelay(`UPDATE payouts SET status='processing', updated_at=now() WHERE id=$1`, [res.payoutId]);
      expect(r.code).toBe('23514');
      expect(r.message).toContain('PAYOUT_DESTINATION_NOT_VERIFIED');
      expect((await asRelay(`UPDATE payouts SET status='cancelled', updated_at=now() WHERE id=$1`, [res.payoutId])).code).toBeNull();
    });

    it('claimed while verified, unverified before execute → failed and REVERSED under the lock: the money is back, the gateway never called', async () => {
      await fundSeller(AMOUNT);
      const bank = await newBank('bank', true);
      const before = await sellerBal();
      const res = await request(bank);
      expect(await sellerBal()).toBe(before - AMOUNT);
      expect((await asRelay(`UPDATE payouts SET status='processing', updated_at=now() WHERE id=$1`, [res.payoutId])).code).toBeNull();   // the claim, as kv_relay
      await unverify(bank);
      const out: any = await svc('success').execute(tenantA, res.payoutId);
      expect(out).toMatchObject({ status: 'reversed', refusedReason: 'not_verified' });
      const row = (await admin.query(`SELECT status, failure_code, gateway_payout_id FROM payouts WHERE id=$1`, [res.payoutId])).rows[0];
      expect(row).toMatchObject({ status: 'reversed', failure_code: 'bank_account_not_verified', gateway_payout_id: null });
      expect(await sellerBal()).toBe(before);   // funds returned — the existing reversal posting
      const rev = await admin.query(`SELECT COALESCE(SUM(amount_minor),0)::text s FROM ledger_entries WHERE txn_id=(SELECT id FROM ledger_transactions WHERE idempotency_key=$1)`, [`payout-reverse:${res.payoutId}`]);
      expect(rev.rows[0].s).toBe('0');
      expect((await admin.query(`SELECT count(*)::int n FROM ledger_transactions WHERE idempotency_key=$1`, [`payout-exec:${res.payoutId}`])).rows[0].n).toBe(0);
    });
  });

  it('reconciliation: ledger is zero-sum + balances match; an injected imbalance is caught', async () => {
    const zs = await recon.runZeroSumCheck(sysTx(), 24);
    expect(zs.ok).toBe(true);
    const bal = await recon.runInternalBalanceCheck(sysTx());
    expect(bal.ok).toBe(true);

    // inject corruption: tamper one entry's amount → zero-sum must now FAIL (the net fires).
    // PC-56 TEST-1: ledger_entries is now append-only by TRIGGER (Golden Law 2 — every role, the owner included), so the tamper
    // runs with triggers off for that one statement (session_replication_role = replica, superuser-only: exactly the
    // out-of-band corruption the net exists to catch). And it is UNDONE afterwards: as written this left a permanently
    // unbalanced transaction in the shared database, so every later "the whole ledger nets to zero" spec failed by run order.
    const tamper = async (delta: 1 | -1, id: string) => {
      const c = await admin.connect();
      try {
        await c.query(`SET session_replication_role = replica`);
        await c.query(`UPDATE ledger_entries SET amount_minor = amount_minor + $2 WHERE id = $1`, [id, delta]);
      } finally { await c.query(`RESET session_replication_role`).catch(() => undefined); c.release(); }
    };
    const victim = String((await admin.query(`SELECT id FROM ledger_entries ORDER BY id DESC LIMIT 1`)).rows[0].id);
    await tamper(1, victim);
    try {
      const zs2 = await recon.runZeroSumCheck(sysTx(), 24);
      expect(zs2.ok).toBe(false);
      expect(zs2.mismatches.length).toBeGreaterThanOrEqual(1);
      const persisted = await admin.query(`SELECT status FROM reconciliation_runs WHERE id=$1`, [zs2.runId]);
      expect(persisted.rows[0].status).toBe('mismatch');
    } finally {
      await tamper(-1, victim);
    }
    expect((await recon.runZeroSumCheck(sysTx(), 24)).ok).toBe(true);   // and the ledger is whole again
  });
});
