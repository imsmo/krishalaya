// src/__tests__/follow21-settlement-legs.integration.spec.ts · PC-56 FOLLOW-21 — EVERY SETTLEMENT LEG MIRRORS ITS RESERVATION (integration).
//
// MONEY TERRITORY (Law 9). Over the database the harness builds from the real chain (0001–0276 + seeds), the REAL wallet boundary, the REAL
// PayoutService (executor), the REAL webhook handler (signed delivery → settleProcessing) and the REAL reconciliation service (status pull →
// settleProcessing). The provider is an in-memory stub (no network). Each producer's row is written by THAT producer's own code:
//   member  → PayoutService.requestPayout (the reservation: the member's wallet → platform Payouts, in the payout's currency);
//   loan    → LoanDisbursementRepository.insertBatch + insertPayout (the statements LoanDisbursementService.run issues; no reservation);
//   co-op   → CoopPayoutRepository.insertBatch + insertPayout (the statements CoopPayoutService.confirm issues; no reservation).
// For EVERY producer × outcome × path (executor, webhook, reconciliation) it reads the ledger back and asserts:
//   • money conservation: over every wallet movement that names the payout (its reservation and its settlement), each account nets to ZERO
//     on failure; on success only the payer's debit and Gateway's credit remain (member), or nothing moved at all (loan, co-op);
//   • every entry is in the payout's own currency (L-1: an AED payout settles in AED by every path);
//   • a loan / co-op failure credits NO user wallet and writes ONE owner notice; a member's failure returns the money to that member's wallet;
//   • an idempotent re-delivery of the webhook (a new event id and a replay of the same one) adds no leg and no notice.
import { randomBytes, randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { makeTenant, makeUser } from '../../test/helpers/fixtures';
import { markBankVerified } from '../../test/helpers/bank-verified';
import { AppConfig } from '../core/config/app-config';
import { PgPoolProvider } from '../core/database/pg-pool.provider';
import { ShardRouter } from '../core/sharding/shard-router';
import { PgUnitOfWork } from '../core/database/unit-of-work.pg';
import { PgReadReplicaProvider } from '../core/database/read-replica.pg';
import { PgOutboxWriter } from '../core/outbox/outbox.writer.pg';
import { PgIdempotencyService } from '../core/idempotency/idempotency.service.pg';
import { AuditWriter } from '../core/audit/audit.writer';
import { PromMetrics } from '../core/observability/metrics.prom';
import { LedgerRepository } from '../core/wallet/ledger.repository';
import { InProcessWalletClient } from '../core/wallet/wallet.client.inprocess';
import { userMain, platform, PlatformAccount } from '../core/wallet/account-codes';
import { uuidv7 } from '../core/database/uuid.util';
import { PayoutRepository } from '../modules/payments/repositories/payout.repository';
import { PayoutService } from '../modules/payments/services/payout.service';
import { PaymentsPublisher } from '../modules/payments/events/payments.publisher';
import { RazorpayPayoutWebhookHandler } from '../modules/payments/events/handlers/razorpay-webhook.handler';
import { PayoutReconciliationService } from '../modules/payments/services/payout-reconciliation.service';
import { PayoutGateway, ProviderPayoutStatus } from '../modules/payments/gateway/payout-gateway.port';
import { PAYOUT_RECON_GRACE_MINUTES } from '../modules/payments/domain/payout-recon';
import { PAYOUT_OWNER_REPLAN_EVENT } from '../modules/payments/domain/payout-settlement';
import { LoanDisbursementRepository } from '../modules/fintech/repositories/loan-disbursement.repository';
import { CoopPayoutRepository } from '../modules/memberships/repositories/coop-payout.repository';

const APP_URL = process.env.DATABASE_URL;
const ADMIN_URL = process.env.DATABASE_ADMIN_URL;
const run = APP_URL && ADMIN_URL ? describe : describe.skip;
/** A random value made at run time for a setting AppConfig requires (nothing real is signed with it). */
const fresh = () => randomBytes(24).toString('hex');

type Producer = 'member' | 'loan' | 'coop';
type Path = 'executor' | 'webhook' | 'recon';
type Outcome = 'success' | 'failure';

run('PC-56 FOLLOW-21 · producer × outcome × path: the settlement mirrors the reservation (integration, real wallet, stub provider, no network)', () => {
  let admin: Pool; let pools: PgPoolProvider; let uow: PgUnitOfWork; let wallet: InProcessWalletClient; let repo: PayoutRepository;
  let payouts: PayoutService; let webhook: RazorpayPayoutWebhookHandler; let recon: PayoutReconciliationService;
  let loans: LoanDisbursementRepository; let coops: CoopPayoutRepository;
  const T = randomUUID(); const payee = randomUUID(); const bank = randomUUID();
  const AMOUNT = 14900n;

  // ---- the in-memory provider (answers per payout id) -----------------------------------------------------------------------------
  const answers = new Map<string, { create: 'success' | 'failed' | 'processing'; status?: ProviderPayoutStatus }>();
  const gateway: PayoutGateway = {
    providerCode: 'razorpayx',
    createPayout: async (i) => {
      const a = answers.get(i.payoutId);
      if (!a) throw new Error('no answer staged');
      return { gatewayPayoutId: `pout_f21_${i.payoutId}`, status: a.create, ...(a.create === 'failed' ? { failureCode: 'invalid_account' } : {}) };
    },
    getPayoutStatus: async (ref) => {
      const a = answers.get(ref.referenceId);
      return a?.status ? { outcome: 'found', gatewayPayoutId: `pout_f21_${ref.referenceId}`, status: a.status } : { outcome: 'unknown', reason: 'unstaged' };
    },
  };
  const deliver = async (event: 'payout.processed' | 'payout.failed' | 'payout.reversed', payoutId: string, eventId = `evt_${randomUUID()}`) => {
    const raw = JSON.stringify({ entity: 'event', event, id: eventId,
      payload: { payout: { entity: { id: `pout_f21_${payoutId}`, entity: 'payout', reference_id: payoutId, status: event.split('.')[1], notes: { tenant_id: T, payout_id: payoutId } } } } });
    return webhook.ingest(raw, webhook.sign(raw));
  };

  // ---- the producers ----------------------------------------------------------------------------------------------------------------
  const fund = async (amount: bigint, cur: string) => uow.run(T, async (tx) => {
    await wallet.post(tx, { tenantId: T, txnType: 'order_payment', idempotencyKey: `fund:${randomUUID()}`,
      legs: [ { account: userMain(payee, cur), amountMinor: amount }, { account: platform(PlatformAccount.Gateway, cur), amountMinor: -amount } ] });
  }, { userId: 'system' });
  const produce = async (producer: Producer, cur: string): Promise<string> => {
    if (producer === 'member') {
      await fund(AMOUNT, cur);
      const r = await payouts.requestPayout(T, payee, `idem-${randomUUID()}`, { amountMinor: AMOUNT.toString(), bankAccountId: bank, purpose: 'settlement', currencyCode: cur } as any);
      return r.payoutId as string;
    }
    const id = uuidv7(); const batchId = uuidv7(); const runId = uuidv7();
    await uow.run(T, async (tx) => {
      if (producer === 'loan') {
        await loans.insertBatch(tx, { id: batchId, tenantId: T, totalMinor: AMOUNT.toString(), count: 1 });
        await loans.insertPayout(tx, { id, tenantId: T, userId: payee, bankAccountId: bank, runId, applicationId: uuidv7(), amountMinor: AMOUNT.toString(), currencyCode: cur, batchId });
      } else {
        await coops.insertBatch(tx, { id: batchId, tenantId: T, batchType: 'coop_dividend', totalMinor: AMOUNT.toString(), count: 1 });
        await coops.insertPayout(tx, { id, tenantId: T, userId: payee, bankAccountId: bank, purposeCode: 'dividend', runId, amountMinor: AMOUNT.toString(), currencyCode: cur, batchId });
      }
    }, { userId: payee });
    return id;
  };
  /** What the executor's claim leaves: `processing` (set as the claim would, triggers off for the batch gate, which is not under test here). */
  const claim = async (id: string, ageMin = 0) => {
    const c = await admin.connect();
    try {
      await c.query('BEGIN'); await c.query(`SET LOCAL session_replication_role = replica`);
      await c.query(`UPDATE payouts SET status = 'processing', updated_at = now() - make_interval(mins => $2) WHERE id = $1`, [id, ageMin]);
      await c.query('COMMIT');
    } catch (e) { await c.query('ROLLBACK').catch(() => undefined); throw e; } finally { c.release(); }
  };
  const age = async (id: string) => {
    const c = await admin.connect();
    try {
      await c.query('BEGIN'); await c.query(`SET LOCAL session_replication_role = replica`);
      await c.query(`UPDATE payouts SET updated_at = now() - make_interval(mins => $2) WHERE id = $1`, [id, PAYOUT_RECON_GRACE_MINUTES + 5]);
      await c.query('COMMIT');
    } catch (e) { await c.query('ROLLBACK').catch(() => undefined); throw e; } finally { c.release(); }
  };

  /** Drive one payout through one path to one outcome. */
  const settle = async (id: string, path: Path, outcome: Outcome) => {
    await claim(id);
    if (path === 'executor') {
      answers.set(id, { create: outcome === 'success' ? 'success' : 'failed' });
      return payouts.execute(T, id);
    }
    answers.set(id, { create: 'processing' });
    expect(await payouts.execute(T, id)).toEqual({ payoutId: id, status: 'processing' });
    if (path === 'webhook') return deliver(outcome === 'success' ? 'payout.processed' : 'payout.reversed', id);
    answers.set(id, { create: 'processing', status: outcome === 'success' ? 'processed' : 'reversed' });
    await age(id);
    return recon.reconcile(T, id);
  };

  // ---- the ledger, read back ---------------------------------------------------------------------------------------------------------
  /** Every wallet movement that names this payout (its reservation `payout:<id>` and any settlement), netted per account. */
  const movements = async (id: string) => (await admin.query(
    `SELECT a.owner_kind::text AS kind, a.account_code AS code, a.currency_code AS cur, a.owner_user_id AS uid,
            SUM(e.amount_minor)::text AS net, count(*)::int AS n, bool_and(e.currency_code = a.currency_code) AS same_cur
       FROM ledger_transactions t JOIN ledger_entries e ON e.txn_id = t.id JOIN wallet_accounts a ON a.id = e.account_id
      WHERE t.reference_type = 'payout' AND t.reference_id = $1
      GROUP BY 1,2,3,4 ORDER BY 1,2,3`, [id])).rows;
  const txnKeys = async (id: string) => (await admin.query(
    `SELECT idempotency_key AS k FROM ledger_transactions WHERE reference_type = 'payout' AND reference_id = $1`, [id])).rows.map((r) => String(r.k).split(':')[0]).sort();
  const entryCurrencies = async (id: string) => (await admin.query(
    `SELECT DISTINCT e.currency_code AS c FROM ledger_transactions t JOIN ledger_entries e ON e.txn_id = t.id WHERE t.reference_type = 'payout' AND t.reference_id = $1`, [id])).rows.map((r) => r.c);
  const statusOf = async (id: string) => (await admin.query(`SELECT status::text AS s, ledger_txn_id AS l FROM payouts WHERE id = $1`, [id])).rows[0];
  const notices = async (id: string) => (await admin.query(
    `SELECT payload FROM outbox_events WHERE tenant_id = $1 AND aggregate_id = $2 AND event_type = $3`, [T, id, PAYOUT_OWNER_REPLAN_EVENT])).rows.map((r) => r.payload);
  const userBalance = async (cur: string) => (await admin.query(
    `SELECT COALESCE(SUM(e.amount_minor), 0)::text AS b FROM ledger_entries e JOIN wallet_accounts a ON a.id = e.account_id
      WHERE a.owner_kind = 'user' AND a.owner_user_id = $1 AND a.currency_code = $2`, [payee, cur])).rows[0].b;
  /** The net movement on the payee's own wallets (every currency) since a snapshot. */
  const payeeNet = async () => (await admin.query(
    `SELECT a.currency_code AS cur, COALESCE(SUM(e.amount_minor), 0)::text AS b FROM ledger_entries e JOIN wallet_accounts a ON a.id = e.account_id
      WHERE a.owner_kind = 'user' AND a.owner_user_id = $1 GROUP BY 1 ORDER BY 1`, [payee])).rows;

  beforeAll(async () => {
    admin = new Pool({ connectionString: ADMIN_URL });
    const cfg = new AppConfig({ NODE_ENV: 'test', DATABASE_URL: APP_URL, JWT_ACCESS_SECRET: fresh(), AUTH_HASH_PEPPER: fresh(), SHARD_COUNT: '1', SANDBOX_WEBHOOK_SECRET: fresh() });
    pools = new PgPoolProvider(cfg);
    const shards = new ShardRouter(cfg);
    uow = new PgUnitOfWork(pools, shards);
    const replica = new PgReadReplicaProvider(pools, shards) as any;
    repo = new PayoutRepository(replica);
    loans = new LoanDisbursementRepository(replica);
    coops = new CoopPayoutRepository(replica);
    const audit = new AuditWriter(pools); const outbox = new PgOutboxWriter();
    const metrics = new PromMetrics(); const idem = new PgIdempotencyService(pools);
    wallet = new InProcessWalletClient(new LedgerRepository());
    payouts = new PayoutService(uow, outbox, idem, metrics, wallet, gateway, audit, repo);
    webhook = new RazorpayPayoutWebhookHandler(uow, idem, metrics, wallet, audit, repo, new PaymentsPublisher(outbox), cfg);
    recon = new PayoutReconciliationService(uow, gateway, repo, webhook, audit, outbox);

    await makeTenant(admin, T, 'F21');
    await makeUser(admin, payee);
    await admin.query(
      `INSERT INTO user_tenant_roles (id, user_id, tenant_id, role_id, kyc_status, is_active)
       SELECT gen_random_uuid(), $1, $2, r.id, 'verified', true FROM roles r WHERE r.code='farmer' ON CONFLICT (user_id, tenant_id, role_id) DO NOTHING`, [payee, T]);
    await admin.query(`INSERT INTO bank_accounts (id, user_id, tenant_id, account_kind, account_last4, ifsc, holder_name, vault_ref) VALUES ($1,$2,$3,'bank','2121','TEST0000277','Payee','fa_f21')`,
      [bank, payee, T]);
    await markBankVerified(admin, bank, T);
  }, 60_000);

  afterAll(async () => {
    // this suite's payouts must not be left processing for another suite's tick
    await admin?.query(`UPDATE payouts SET status='success' WHERE tenant_id=$1 AND status='processing'`, [T]).catch(() => undefined);
    await pools?.onModuleDestroy(); await admin?.end();
  });

  it('S-1 proved on the live chain: no application role may UPDATE the columns that identify the producer', async () => {
    const r = (await admin.query(
      `SELECT r.rolname || '.' || c.col AS rc FROM pg_roles r, unnest(ARRAY['idempotency_key','reference_type','reference_id','user_id','currency_code','amount_minor']) c(col)
        WHERE r.rolname LIKE 'kv\\_%' AND has_column_privilege(r.oid, 'payouts', c.col, 'UPDATE') ORDER BY 1`)).rows;
    expect(r).toEqual([]);
  });

  it('the reservations as written: member → one txn (wallet → Payouts, its currency, key payout:<id>, ledger_txn_id set); loan and co-op → NOTHING', async () => {
    const m = await produce('member', 'AED');
    expect(await txnKeys(m)).toEqual(['payout']);
    expect((await statusOf(m)).l).not.toBeNull();
    expect(await movements(m)).toEqual([
      { kind: 'platform', code: 'payouts', cur: 'AED', uid: null, net: AMOUNT.toString(), n: 1, same_cur: true },
      { kind: 'user', code: 'main', cur: 'AED', uid: payee, net: (-AMOUNT).toString(), n: 1, same_cur: true },
    ]);
    for (const p of ['loan', 'coop'] as const) {
      const id = await produce(p, 'INR');
      expect(await statusOf(id)).toEqual({ s: 'queued', l: null });
      expect(await txnKeys(id)).toEqual([]);
    }
  });

  const CASES: Array<[Producer, string]> = [['member', 'AED'], ['member', 'INR'], ['loan', 'INR'], ['coop', 'AED']];
  const PATHS: Path[] = ['executor', 'webhook', 'recon'];
  for (const [producer, cur] of CASES) {
    for (const path of PATHS) {
      for (const outcome of ['success', 'failure'] as Outcome[]) {
        it(`${producer} (${cur}) · ${path} · ${outcome}: the ledger nets against the reservation; every leg in ${cur}`, async () => {
          const before = await payeeNet();
          const id = await produce(producer, cur);
          await settle(id, path, outcome);
          expect((await statusOf(id)).s).toBe(outcome === 'success' ? 'success' : 'reversed');
          const mv = await movements(id);
          expect(mv.every((r) => r.same_cur && r.cur === cur)).toBe(true);
          expect(await entryCurrencies(id)).toEqual(mv.length ? [cur] : []);
          const nonZero = mv.filter((r) => r.net !== '0').map((r) => `${r.kind}:${r.code}:${r.uid ? 'payee' : '-'}:${r.net}`);
          if (producer === 'member') {
            // success: the payee's debit and Gateway's credit remain, Payouts nets to zero; failure: EVERYTHING nets to zero (conservation)
            expect(nonZero).toEqual(outcome === 'success' ? [`platform:gateway:-:${AMOUNT}`, `user:main:payee:-${AMOUNT}`] : []);
            expect(await txnKeys(id)).toEqual(['payout', outcome === 'success' ? 'payout-exec' : 'payout-reverse']);
            expect(await notices(id)).toEqual([]);
          } else {
            // no reservation, so nothing to mirror and nothing to invert: NO wallet movement at all, on either outcome
            expect(mv).toEqual([]);
            expect(await payeeNet()).toEqual(before);   // NO user wallet credited
            const n = await notices(id);
            if (outcome === 'failure') {
              expect(n).toHaveLength(1);
              expect(n[0]).toMatchObject({ v: 1, payoutId: id, producer: producer === 'loan' ? 'loan_disbursement' : 'coop_run',
                owner: producer === 'loan' ? 'tenant_lending_desk' : 'coop_admin', outcome: 'failure', walletLegs: 0,
                via: path === 'recon' ? 'reconciliation' : path });
            } else expect(n).toEqual([]);
          }
          // the sum of ALL wallet movements for the payout is zero (zero-sum ledger), by every path
          expect(mv.reduce((s, r) => s + BigInt(r.net), 0n)).toBe(0n);
        });
      }
    }
  }

  it('the member AED failure returns the dirhams to the AED wallet; the INR wallet is never touched (F19-3 closed)', async () => {
    const inr0 = await userBalance('INR'); const aed0 = await userBalance('AED');
    const id = await produce('member', 'AED');
    expect(BigInt(await userBalance('AED'))).toBe(BigInt(aed0));   // funded then reserved: back where it was
    await settle(id, 'webhook', 'failure');
    expect(BigInt(await userBalance('AED'))).toBe(BigInt(aed0) + AMOUNT);
    expect(await userBalance('INR')).toBe(inr0);
  });

  it.each(['member', 'loan', 'coop'] as const)('%s · idempotent re-delivery of the webhook (a new event id, then a replay) adds no leg and no notice', async (producer) => {
    const id = await produce(producer, 'AED');
    answers.set(id, { create: 'processing' });
    await claim(id);
    await payouts.execute(T, id);
    const evt = `evt_${randomUUID()}`;
    expect(await deliver('payout.failed', id, evt)).toMatchObject({ ok: true, payoutId: id, status: 'reversed' });
    const keys = await txnKeys(id); const mv = await movements(id); const n = (await notices(id)).length;
    expect(await deliver('payout.reversed', id)).toMatchObject({ ok: true, payoutId: id, status: 'reversed' });
    expect(await deliver('payout.failed', id, evt)).toMatchObject({ ok: true, payoutId: id, status: 'reversed' });
    expect(await deliver('payout.processed', id)).toMatchObject({ ok: true, payoutId: id, status: 'reversed' });
    expect(await txnKeys(id)).toEqual(keys);
    expect(await movements(id)).toEqual(mv);
    expect((await notices(id)).length).toBe(n);
    expect(n).toBe(producer === 'member' ? 0 : 1);
  });
});
