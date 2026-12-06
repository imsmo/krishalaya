// src/__tests__/follow20-provider-reference.integration.spec.ts · PC-56 FOLLOW-20 — A REAL RAZORPAYX PAYOUT CAN BE SENT AND SETTLED.
//
// Over the database the harness builds from the real chain (migrations 0001–0276 + seeds), with the REAL RazorpayX adapter and NO NETWORK:
// global fetch is an in-memory provider that refuses any URL outside http://provider.invalid. A real reserved payout (requestPayout), claimed
// (processing, as the executor's claim leaves it), executed by the real PayoutService over the real unit of work and wallet boundary:
//   P-1  the provider is told ONE reference, payouts.id (36 ≤ 40), as reference_id AND the idempotency header; idempotency_key is unchanged;
//   P-2  the create body carries notes { tenant_id, payout_id } and nothing else; a signed webhook built from the SAME entity the provider
//        stored (its notes echoed back, as RazorpayX documents) is accepted by `parse`, and settles the payout EXACTLY ONCE — a second
//        delivery (new event id) and a replay (same event id) change nothing; the failure branch reverses exactly once;
//   P-1  reconciliation (the status pull, by list when the send timed out) asks for the same reference and settles once;
//   P-3  the payout_reconciliation row is OFF (the harness applies the chain differently; a migrate-only database is probed in the notes).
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
import { PayoutRepository } from '../modules/payments/repositories/payout.repository';
import { PayoutService } from '../modules/payments/services/payout.service';
import { PaymentsPublisher } from '../modules/payments/events/payments.publisher';
import { RazorpayPayoutWebhookHandler } from '../modules/payments/events/handlers/razorpay-webhook.handler';
import { RazorpayXGateway } from '../modules/payments/gateway/razorpayx.gateway';
import { PayoutReconciliationService } from '../modules/payments/services/payout-reconciliation.service';
import { PROVIDER_REFERENCE_MAX } from '../modules/payments/domain/payout-provider-reference';
import { InfraError } from '../shared/errors/app-error';

const APP_URL = process.env.DATABASE_URL;
const ADMIN_URL = process.env.DATABASE_ADMIN_URL;
const run = APP_URL && ADMIN_URL ? describe : describe.skip;
/** A random value made at run time for a setting AppConfig requires (nothing real is signed with it). */
const fresh = () => randomBytes(24).toString('hex');

run('PC-56 FOLLOW-20 · one provider reference, notes the webhook can read (integration, real adapter, in-memory provider, no network)', () => {
  let admin: Pool; let pools: PgPoolProvider; let uow: PgUnitOfWork; let wallet: InProcessWalletClient; let repo: PayoutRepository;
  let payouts: PayoutService; let webhook: RazorpayPayoutWebhookHandler; let recon: PayoutReconciliationService;
  const realFetch = global.fetch;
  const T = randomUUID(); const payee = randomUUID(); const bank = randomUUID();
  const AMOUNT = 27600n;

  // ---- the in-memory RazorpayX -------------------------------------------------------------------------------------------------------
  const store = new Map<string, Record<string, any>>();   // by idempotency header
  const calls: Array<{ method: string; url: string; headers: Record<string, string>; body?: any }> = [];
  let n = 0; let timeoutNextPost = false;
  const reply = (status: number, body: unknown) => ({ ok: status >= 200 && status < 300, status, json: async () => body }) as any;
  const fakeFetch = async (u: any, init: any) => {
    const url = new URL(String(u));
    if (url.origin !== 'http://provider.invalid') throw new Error(`network refused in a test: ${url.origin}`);
    const body = init.body === undefined ? undefined : JSON.parse(init.body);
    calls.push({ method: init.method, url: String(u), headers: init.headers, body });
    if (init.method === 'POST' && url.pathname === '/v1/payouts') {
      const key = init.headers['x-payout-idempotency'];
      const e = store.get(key) ?? { id: `pout_f20_${T.slice(0, 6)}_${++n}`, entity: 'payout', reference_id: body.reference_id, notes: body.notes, status: 'processing' };
      store.set(key, e);
      if (timeoutNextPost) { timeoutNextPost = false; return reply(504, {}); }
      return reply(200, e);
    }
    if (init.method === 'GET' && url.pathname === '/v1/payouts') {
      const items = [...store.values()].filter((e) => e.reference_id === url.searchParams.get('reference_id'));
      return reply(200, { entity: 'collection', count: items.length, items });
    }
    if (init.method === 'GET' && url.pathname.startsWith('/v1/payouts/')) {
      const e = [...store.values()].find((x) => x.id === decodeURIComponent(url.pathname.slice('/v1/payouts/'.length)));
      return e ? reply(200, e) : reply(404, {});
    }
    return reply(400, {});
  };
  const entityOf = (payoutId: string) => [...store.values()].find((e) => e.notes?.payout_id === payoutId)!;
  /** A signed RazorpayX payout webhook built from the entity the provider stored for this payout — the shape RazorpayX documents. */
  const deliver = async (event: 'payout.processed' | 'payout.reversed' | 'payout.failed', payoutId: string, eventId = `evt_${randomUUID()}`) => {
    const e = { ...entityOf(payoutId), status: event.split('.')[1] };
    const raw = JSON.stringify({ entity: 'event', account_id: 'acc_test', event, contains: ['payout'], payload: { payout: { entity: e } }, id: eventId });
    return webhook.ingest(raw, webhook.sign(raw));
  };

  // ---- the database ------------------------------------------------------------------------------------------------------------------
  const fund = async (amount: bigint) => uow.run(T, async (tx) => {
    await wallet.post(tx, { tenantId: T, txnType: 'order_payment', idempotencyKey: `fund:${randomUUID()}`,
      legs: [ { account: userMain(payee), amountMinor: amount }, { account: platform(PlatformAccount.Gateway), amountMinor: -amount } ] });
  }, { userId: 'system' });
  /** A real reserved payout, then what the executor's claim leaves: `processing`, no provider id. */
  const claimed = async () => {
    await fund(AMOUNT);
    const r = await payouts.requestPayout(T, payee, `idem-${randomUUID()}`, { amountMinor: AMOUNT.toString(), bankAccountId: bank, purpose: 'settlement', currencyCode: 'INR' } as any);
    await admin.query(`UPDATE payouts SET status='processing' WHERE id=$1`, [r.payoutId]);
    return r.payoutId as string;
  };
  const rowOf = async (id: string) => (await admin.query(
    `SELECT status::text AS s, gateway_payout_id AS g, idempotency_key AS k, failure_code AS fc FROM payouts WHERE id = $1`, [id])).rows[0];
  const effects = async (id: string) => (await admin.query(
    `SELECT t.idempotency_key AS k, COALESCE(SUM(e.amount_minor) FILTER (WHERE e.amount_minor > 0), 0)::text AS moved
       FROM ledger_transactions t LEFT JOIN ledger_entries e ON e.txn_id = t.id
      WHERE t.idempotency_key IN ($1, $2) GROUP BY t.idempotency_key ORDER BY 1`, [`payout-exec:${id}`, `payout-reverse:${id}`]))
    .rows.map((x) => `${String(x.k).split(':')[0]}:${x.moved}`);
  const auditCount = async (id: string, action: string) => Number((await admin.query(
    `SELECT count(*)::int AS n FROM audit_log WHERE tenant_id=$1 AND entity_type='payout' AND entity_id=$2 AND action=$3`, [T, id, action])).rows[0].n);
  const eventsOf = async (id: string, type: string) => Number((await admin.query(
    `SELECT count(*)::int AS n FROM outbox_events WHERE tenant_id=$1 AND aggregate_id=$2 AND event_type=$3`, [T, id, type])).rows[0].n);

  beforeAll(async () => {
    global.fetch = fakeFetch as any;
    admin = new Pool({ connectionString: ADMIN_URL });
    const cfg = new AppConfig({ NODE_ENV: 'test', DATABASE_URL: APP_URL, JWT_ACCESS_SECRET: fresh(), AUTH_HASH_PEPPER: fresh(), SHARD_COUNT: '1', SANDBOX_WEBHOOK_SECRET: fresh() });
    pools = new PgPoolProvider(cfg);
    const shards = new ShardRouter(cfg);
    uow = new PgUnitOfWork(pools, shards);
    repo = new PayoutRepository(new PgReadReplicaProvider(pools, shards) as any);
    const audit = new AuditWriter(pools); const outbox = new PgOutboxWriter();
    const metrics = new PromMetrics(); const idem = new PgIdempotencyService(pools);
    wallet = new InProcessWalletClient(new LedgerRepository());
    const passThrough = { run: (_dep: string, fn: () => Promise<unknown>) => fn(), configure: () => undefined } as any;
    const gateway = new RazorpayXGateway({ keyId: 'rzp_test_unit', keySecret: fresh(), accountNumber: '0000000000', baseUrl: 'http://provider.invalid' }, passThrough);
    payouts = new PayoutService(uow, outbox, idem, metrics, wallet, gateway, audit, repo);
    webhook = new RazorpayPayoutWebhookHandler(uow, idem, metrics, wallet, audit, repo, new PaymentsPublisher(outbox), cfg);
    recon = new PayoutReconciliationService(uow, gateway, repo, webhook, audit, outbox);

    await makeTenant(admin, T, 'F20');
    await makeUser(admin, payee);
    await admin.query(
      `INSERT INTO user_tenant_roles (id, user_id, tenant_id, role_id, kyc_status, is_active)
       SELECT gen_random_uuid(), $1, $2, r.id, 'verified', true FROM roles r WHERE r.code='farmer' ON CONFLICT (user_id, tenant_id, role_id) DO NOTHING`, [payee, T]);
    await admin.query(`INSERT INTO bank_accounts (id, user_id, tenant_id, account_kind, account_last4, ifsc, holder_name, vault_ref) VALUES ($1,$2,$3,'bank','2020','TEST0000276','Payee','fa_f20')`,
      [bank, payee, T]);
    await markBankVerified(admin, bank, T);
  }, 60_000);

  afterAll(async () => {
    global.fetch = realFetch;
    // this suite's payouts must not be left processing for another suite's tick
    await admin?.query(`UPDATE payouts SET status='success' WHERE tenant_id=$1 AND status='processing'`, [T]).catch(() => undefined);
    await pools?.onModuleDestroy(); await admin?.end();
  });

  it('P-3: payout_reconciliation exists, OFF (0276 + seed 0009); payouts.id is uuid for every producer, and no role may UPDATE it', async () => {
    expect((await admin.query(`SELECT is_enabled, rollout_pct, rules FROM feature_flags WHERE key='payout_reconciliation'`)).rows).toEqual([{ is_enabled: false, rollout_pct: 100, rules: {} }]);
    expect((await admin.query(`SELECT format_type(atttypid, atttypmod) AS t FROM pg_attribute WHERE attrelid='payouts'::regclass AND attname='id'`)).rows[0].t).toBe('uuid');
    const upd = (await admin.query(
      `SELECT rolname FROM pg_roles WHERE rolname LIKE 'kv\\_%' AND has_column_privilege(oid, 'payouts', 'id', 'UPDATE') ORDER BY 1`)).rows;
    expect(upd).toEqual([]);
  });

  let first = '';
  it('P-1 / P-2: execute sends ONE reference (payouts.id) as reference_id and the header, and notes { tenant_id, payout_id } only', async () => {
    first = await claimed();
    calls.length = 0;
    expect(await payouts.execute(T, first)).toEqual({ payoutId: first, status: 'processing' });
    expect(calls).toHaveLength(1);
    const post = calls[0];
    expect([post.method, new URL(post.url).pathname]).toEqual(['POST', '/v1/payouts']);
    expect(post.headers['x-payout-idempotency']).toBe(first);
    expect(post.body.reference_id).toBe(first);
    expect(post.body.reference_id.length).toBeLessThanOrEqual(PROVIDER_REFERENCE_MAX);
    expect(post.body.notes).toEqual({ tenant_id: T, payout_id: first });
    const row = await rowOf(first);
    expect(row).toEqual({ s: 'processing', g: entityOf(first).id, k: `payout:${first}`, fc: null });   // idempotency_key unchanged
    expect(await effects(first)).toEqual([]);
  });

  it('P-2: a signed webhook built from that entity settles the payout EXACTLY ONCE (a new delivery and a replay change nothing)', async () => {
    const evt = `evt_${randomUUID()}`;
    expect(await deliver('payout.processed', first, evt)).toMatchObject({ ok: true, payoutId: first, status: 'success' });
    expect(await rowOf(first)).toMatchObject({ s: 'success', g: entityOf(first).id });
    expect(await effects(first)).toEqual([`payout-exec:${AMOUNT}`]);
    expect(await deliver('payout.processed', first)).toMatchObject({ ok: true, payoutId: first, status: 'success' });   // a second delivery
    expect(await deliver('payout.processed', first, evt)).toMatchObject({ ok: true, payoutId: first, status: 'success' });   // a replay
    expect(await effects(first)).toEqual([`payout-exec:${AMOUNT}`]);
    expect(await eventsOf(first, 'payments.payout_succeeded')).toBe(1);
  });

  it('P-2: the failure branch — payout.reversed from the same entity returns the money EXACTLY ONCE', async () => {
    const id = await claimed();
    await payouts.execute(T, id);
    expect(await deliver('payout.reversed', id)).toMatchObject({ ok: true, payoutId: id, status: 'reversed' });
    expect(await deliver('payout.failed', id)).toMatchObject({ ok: true, payoutId: id, status: 'reversed' });
    expect(await effects(id)).toEqual([`payout-reverse:${AMOUNT}`]);
    expect(await auditCount(id, 'payout.reversed')).toBe(1);
  });

  it('without notes.tenant_id the same event is ignored (what F19-1 was), so the notes are what make the webhook work', async () => {
    const id = await claimed();
    await payouts.execute(T, id);
    const e = { ...entityOf(id), status: 'processed', notes: { payout_id: id } };
    const raw = JSON.stringify({ entity: 'event', event: 'payout.processed', payload: { payout: { entity: e } }, id: `evt_${randomUUID()}` });
    expect(await webhook.ingest(raw, webhook.sign(raw))).toEqual({ ok: true, ignored: true });
    expect(await rowOf(id)).toMatchObject({ s: 'processing' });
    expect(await deliver('payout.processed', id)).toMatchObject({ payoutId: id, status: 'success' });
    expect(await effects(id)).toEqual([`payout-exec:${AMOUNT}`]);
  });

  it('P-1: the send timed out (no provider id stored) → reconciliation asks for the SAME reference, finds it, and settles once', async () => {
    const id = await claimed();
    timeoutNextPost = true; calls.length = 0;
    await expect(payouts.execute(T, id)).rejects.toBeInstanceOf(InfraError);
    expect(await rowOf(id)).toMatchObject({ s: 'processing', g: null });
    entityOf(id).status = 'processed';
    // past the grace (the test clock: updated_at moved back with the triggers off, as in FOLLOW-19's spec)
    const c = await admin.connect();
    try {
      await c.query('BEGIN'); await c.query(`SET LOCAL session_replication_role = replica`);
      await c.query(`UPDATE payouts SET updated_at = now() - interval '2 hours' WHERE id = $1`, [id]);
      await c.query('COMMIT');
    } catch (e) { await c.query('ROLLBACK').catch(() => undefined); throw e; } finally { c.release(); }
    expect(await recon.reconcile(T, id)).toEqual({ outcome: 'settled', status: 'success' });
    const post = calls.find((x) => x.method === 'POST')!; const get = calls.find((x) => x.method === 'GET')!;
    expect(new URL(get.url).searchParams.get('reference_id')).toBe(post.body.reference_id);
    expect(post.body.reference_id).toBe(id);
    expect(await rowOf(id)).toMatchObject({ s: 'success', g: entityOf(id).id });
    expect(await effects(id)).toEqual([`payout-exec:${AMOUNT}`]);
    // and the webhook arriving late changes nothing
    expect(await deliver('payout.processed', id)).toMatchObject({ payoutId: id, status: 'success' });
    expect(await effects(id)).toEqual([`payout-exec:${AMOUNT}`]);
  });
});
