// src/__tests__/follow19-payout-recon.integration.spec.ts · PC-56 FOLLOW-19 R-2 — A PAYOUT THAT LEFT FOR THE PROVIDER IS ALWAYS ACCOUNTED FOR.
//
// Over the database the harness builds from the real chain (migrations + seeds), `payout_reconciliation` as seeded (OFF), switched on ONLY
// inside this spec and restored after. The clock ticks on a pool that LOGS IN AS kv_relay (the runner's role); each payout is reconciled as
// kv_app under RLS (the real PayoutReconciliationService over the real unit of work, the real wallet boundary, the real webhook handler's
// settle path, the real 0268 trigger). The provider is the SANDBOX gateway (no network), told per reference what to answer; its createPayout
// is spied on and must never be called.
//   OFF → no connection, no query, no provider call, nothing changes;
//   ON  → every row of the decision table; a payout inside the grace is untouched (and never asked about); not_found is never failed,
//         never re-sent, and escalates ONCE after 24 h; unknown is untouched; a re-run changes nothing;
//   the webhook / reconciliation race in both orders gives exactly ONE wallet effect.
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
import { InMemoryCacheService } from '../core/cache/cache.service.in-memory';
import { FlagsService } from '../core/feature-flags/flags.service';
import { PromMetrics } from '../core/observability/metrics.prom';
import { LedgerRepository } from '../core/wallet/ledger.repository';
import { InProcessWalletClient } from '../core/wallet/wallet.client.inprocess';
import { userMain, platform, PlatformAccount } from '../core/wallet/account-codes';
import { cadenceOf } from '../core/jobs/clock-cadence';
import { PayoutRepository } from '../modules/payments/repositories/payout.repository';
import { PayoutService } from '../modules/payments/services/payout.service';
import { PaymentsPublisher } from '../modules/payments/events/payments.publisher';
import { RazorpayPayoutWebhookHandler } from '../modules/payments/events/handlers/razorpay-webhook.handler';
import { SandboxPayoutGateway, type SandboxPayoutStatusMode } from '../modules/payments/gateway/sandbox-payout.gateway';
import { PayoutReconciliationService } from '../modules/payments/services/payout-reconciliation.service';
import { PayoutReconciliationClock, PAYOUT_RECONCILIATION_FLAG } from '../modules/payments/jobs/payout-reconciliation.job';
import { PAYOUT_RECON_UNRESOLVED_EVENT } from '../modules/payments/domain/payout-recon';
import { providerReferenceFor } from '../modules/payments/domain/payout-provider-reference';

const APP_URL = process.env.DATABASE_URL;
const ADMIN_URL = process.env.DATABASE_ADMIN_URL;
const run = APP_URL && ADMIN_URL ? describe : describe.skip;
/** A random value made at run time for a setting AppConfig requires, and for the scratch kv_relay login (nothing real is signed with it). */
const fresh = () => randomBytes(24).toString('hex');
const H = 60;   // minutes

run('PC-56 FOLLOW-19 · payout reconciliation (integration, kv_relay login, kv_app under RLS, sandbox provider, no network)', () => {
  let admin: Pool; let relay: Pool; let pools: PgPoolProvider; let cache: InMemoryCacheService; let flags: FlagsService;
  let uow: PgUnitOfWork; let wallet: InProcessWalletClient; let repo: PayoutRepository; let payouts: PayoutService;
  let webhook: RazorpayPayoutWebhookHandler; let audit: AuditWriter; let outbox: PgOutboxWriter;
  let flagBefore: { is_enabled: boolean; rollout_pct: number; rules: unknown } | undefined;
  const T = randomUUID(); const seller = randomUUID(); const bank = randomUUID();
  const AMOUNT = 31415n;
  /** What the sandbox provider answers, per payout reference (FOLLOW-20 P-1: providerReferenceFor = payouts.id). Anything not listed: unknown. */
  const answers = new Map<string, SandboxPayoutStatusMode>();
  const gateway = new SandboxPayoutGateway('success', (ref) => answers.get(ref.referenceId) ?? 'unknown');
  const statusCalls: string[] = [];
  let createSpy: jest.SpyInstance; let statusSpy: jest.SpyInstance;
  let relayConnects = 0;
  const countingRelay = () => ({ connect: async () => { relayConnects += 1; return relay.connect(); } }) as unknown as Pool;
  let svc: PayoutReconciliationService; let clock: PayoutReconciliationClock;

  const setFlag = async (on: boolean) => {
    await admin.query(`UPDATE feature_flags SET is_enabled = $2, rollout_pct = 100, rules = '{}'::jsonb WHERE key = $1`, [PAYOUT_RECONCILIATION_FLAG, on]);
    for (const k of [`flag:${PAYOUT_RECONCILIATION_FLAG}`, `flagstale:${PAYOUT_RECONCILIATION_FLAG}`]) await cache.del(k);
  };
  const fund = async (amount: bigint) => uow.run(T, async (tx) => {
    await wallet.post(tx, { tenantId: T, txnType: 'order_payment', idempotencyKey: `fund:${randomUUID()}`,
      legs: [ { account: userMain(seller), amountMinor: amount }, { account: platform(PlatformAccount.Gateway), amountMinor: -amount } ] });
  }, { userId: 'system' });
  /** A real reserved payout (requestPayout: the wallet debit + the queued row), then what the executor's claim leaves: `processing`, with or
   *  without the provider's id, resting `ageMin` minutes (the test clock: updated_at set with the triggers off, as the claim would have). */
  const processing = async (o: { ageMin: number; gw?: string; answer: SandboxPayoutStatusMode }) => {
    await fund(AMOUNT);
    const r = await payouts.requestPayout(T, seller, `idem-${randomUUID()}`, { amountMinor: AMOUNT.toString(), bankAccountId: bank, purpose: 'settlement', currencyCode: 'INR' } as any);
    const id = r.payoutId as string;
    await admin.query(`UPDATE payouts SET status='processing' WHERE id=$1`, [id]);
    const c = await admin.connect();
    try {
      await c.query('BEGIN'); await c.query(`SET LOCAL session_replication_role = replica`);
      await c.query(`UPDATE payouts SET gateway_payout_id = $2, updated_at = now() - make_interval(mins => $3) WHERE id = $1`, [id, o.gw ?? null, o.ageMin]);
      await c.query('COMMIT');
    } catch (e) { await c.query('ROLLBACK').catch(() => undefined); throw e; } finally { c.release(); }
    const key = providerReferenceFor({ id });   // PC-56 FOLLOW-20 P-1: the reference the provider was told (= payouts.id, not idempotency_key)
    answers.set(key, o.answer);
    return { id, key };
  };
  const payoutOf = async (id: string) => (await admin.query(
    `SELECT status::text AS s, gateway_payout_id AS g, failure_code AS fc, updated_at FROM payouts WHERE id = $1`, [id])).rows[0];
  /** The wallet effects of a payout after its reservation: how many exec / reverse postings, and what each moved. */
  const effects = async (id: string) => {
    const r = await admin.query(
      `SELECT t.idempotency_key AS k, COALESCE(SUM(e.amount_minor) FILTER (WHERE e.amount_minor > 0), 0)::text AS moved, COALESCE(SUM(e.amount_minor), 0)::text AS net
         FROM ledger_transactions t LEFT JOIN ledger_entries e ON e.txn_id = t.id
        WHERE t.idempotency_key IN ($1, $2) GROUP BY t.idempotency_key ORDER BY 1`, [`payout-exec:${id}`, `payout-reverse:${id}`]);
    return r.rows.map((x) => `${String(x.k).split(':')[0]}:${x.moved}:${x.net}`);
  };
  const auditCount = async (id: string, action: string) => Number((await admin.query(
    `SELECT count(*)::int AS n FROM audit_log WHERE tenant_id=$1 AND entity_type='payout' AND entity_id=$2 AND action=$3`, [T, id, action])).rows[0].n);
  const unresolvedEvents = async (id: string) => (await admin.query(
    `SELECT payload FROM outbox_events WHERE tenant_id=$1 AND event_type=$2 AND aggregate_id=$3`, [T, PAYOUT_RECON_UNRESOLVED_EVENT, id])).rows.map((r) => r.payload);
  const deliver = async (event: string, gw: string) => {
    const body = JSON.stringify({ id: `evt_${randomUUID()}`, event, payload: { payout: { entity: { id: gw, status: event.split('.')[1], notes: { tenant_id: T } } } } });
    return webhook.ingest(body, webhook.sign(body));
  };

  beforeAll(async () => {
    admin = new Pool({ connectionString: ADMIN_URL });
    flagBefore = (await admin.query(`SELECT is_enabled, rollout_pct, rules FROM feature_flags WHERE key = $1`, [PAYOUT_RECONCILIATION_FLAG])).rows[0];
    const relayPassword = fresh();   // hex only: safe inside the literal below
    await admin.query(`ALTER ROLE kv_relay WITH LOGIN PASSWORD '${relayPassword}'`);
    const u = new URL(APP_URL as string); u.username = 'kv_relay'; u.password = relayPassword;
    relay = new Pool({ connectionString: u.toString(), max: 2, application_name: 'follow19-relay' });

    const cfg = new AppConfig({ NODE_ENV: 'test', DATABASE_URL: APP_URL, JWT_ACCESS_SECRET: fresh(), AUTH_HASH_PEPPER: fresh(), SHARD_COUNT: '1', SANDBOX_WEBHOOK_SECRET: fresh() });
    pools = new PgPoolProvider(cfg);
    const shards = new ShardRouter(cfg);
    uow = new PgUnitOfWork(pools, shards);
    repo = new PayoutRepository(new PgReadReplicaProvider(pools, shards) as any);
    cache = new InMemoryCacheService();
    flags = new FlagsService(pools, cache);
    audit = new AuditWriter(pools); outbox = new PgOutboxWriter();
    const metrics = new PromMetrics(); const idem = new PgIdempotencyService(pools);
    wallet = new InProcessWalletClient(new LedgerRepository());
    payouts = new PayoutService(uow, outbox, idem, metrics, wallet, new SandboxPayoutGateway('success'), audit, repo);
    webhook = new RazorpayPayoutWebhookHandler(uow, idem, metrics, wallet, audit, repo, new PaymentsPublisher(outbox), cfg);
    createSpy = jest.spyOn(gateway, 'createPayout');
    statusSpy = jest.spyOn(gateway, 'getPayoutStatus').mockImplementation(async (ref) => {
      statusCalls.push(ref.referenceId);
      return SandboxPayoutGateway.prototype.getPayoutStatus.call(gateway, ref);
    });
    svc = new PayoutReconciliationService(uow, gateway, repo, webhook, audit, outbox);
    clock = new PayoutReconciliationClock(cadenceOf('payout-reconciliation'), repo, svc, flags);

    await makeTenant(admin, T, 'F19');
    await makeUser(admin, seller);
    await admin.query(
      `INSERT INTO user_tenant_roles (id, user_id, tenant_id, role_id, kyc_status, is_active)
       SELECT gen_random_uuid(), $1, $2, r.id, 'verified', true FROM roles r WHERE r.code='farmer' ON CONFLICT (user_id, tenant_id, role_id) DO NOTHING`, [seller, T]);
    await admin.query(`INSERT INTO bank_accounts (id, user_id, tenant_id, account_kind, account_last4, ifsc, holder_name, vault_ref) VALUES ($1,$2,$3,'bank','1919','TEST0000276','Payee','fa_f19')`,
      [bank, seller, T]);
    await markBankVerified(admin, bank, T);
  }, 60_000);

  afterAll(async () => {
    if (flagBefore) await admin?.query(`UPDATE feature_flags SET is_enabled=$2, rollout_pct=$3, rules=$4 WHERE key=$1`,
      [PAYOUT_RECONCILIATION_FLAG, flagBefore.is_enabled, flagBefore.rollout_pct, flagBefore.rules]);
    // this suite's payouts must not be left processing for another suite's tick
    await admin?.query(`UPDATE payouts SET status='success' WHERE tenant_id=$1 AND status='processing'`, [T]).catch(() => undefined);
    await relay?.end(); await pools?.onModuleDestroy(); await admin?.end();
  });

  it('the flag is seeded OFF, and the clock\'s pool really is kv_relay', async () => {
    expect(flagBefore).toEqual({ is_enabled: false, rollout_pct: 100, rules: {} });
    expect((await relay.query('SELECT current_user AS u')).rows[0].u).toBe('kv_relay');
  });

  const P: Record<string, { id: string; key: string }> = {};
  it('OFF → no kv_relay connection, no query, no provider call; every stale payout stays exactly as it was', async () => {
    P.processedNoId = await processing({ ageMin: 72 * H, answer: 'processed' });
    P.reversed = await processing({ ageMin: 71 * H, gw: `pout_f19_rev_${T.slice(0, 6)}`, answer: 'reversed' });
    P.rejected = await processing({ ageMin: 70 * H, answer: 'rejected' });
    P.failed = await processing({ ageMin: 69 * H, gw: `pout_f19_fail_${T.slice(0, 6)}`, answer: 'failed' });
    P.cancelled = await processing({ ageMin: 68 * H, answer: 'cancelled' });
    P.pendingNoId = await processing({ ageMin: 67 * H, answer: 'pending' });
    P.queuedWithId = await processing({ ageMin: 66 * H, gw: `pout_f19_q_${T.slice(0, 6)}`, answer: 'queued' });
    P.notFoundOld = await processing({ ageMin: 30 * H, answer: 'not_found' });
    P.notFoundYoung = await processing({ ageMin: 3 * H, answer: 'not_found' });
    P.unknown = await processing({ ageMin: 65 * H, gw: `pout_f19_unk_${T.slice(0, 6)}`, answer: 'unknown' });
    P.early = await processing({ ageMin: 5, answer: 'processed' });   // inside the 30-minute grace
    const before = await Promise.all(Object.values(P).map((p) => payoutOf(p.id)));

    await setFlag(false);
    relayConnects = 0; statusCalls.length = 0;
    const r = await clock.tick(countingRelay());
    expect([r.switchedOff, r.examined, relayConnects, statusSpy.mock.calls.length, createSpy.mock.calls.length]).toEqual([true, 0, 0, 0, 0]);
    expect(await Promise.all(Object.values(P).map((p) => payoutOf(p.id)))).toEqual(before);
  });

  it('ON → the decision table, row by row; inside the grace untouched and never asked; createPayout never called', async () => {
    await setFlag(true);
    statusCalls.length = 0;
    const r = await clock.tick(countingRelay());
    expect(r.switchedOff).toBe(false);
    expect(r.failures.filter((f) => Object.values(P).some((p) => p.id === f.payoutId))).toEqual([]);
    const A = String(AMOUNT);

    // found processed → success; the missing provider id is stored; ONE payout-exec posting
    expect(await payoutOf(P.processedNoId.id)).toMatchObject({ s: 'success', g: `sbx_payout_${P.processedNoId.key}` });
    expect(await effects(P.processedNoId.id)).toEqual([`payout-exec:${A}:0`]);
    // found reversed / rejected / failed / cancelled → the webhook's reversal: reversed, the money back to the payee, ONE payout-reverse posting
    for (const [k, code] of [['reversed', 'recon_reversed'], ['rejected', 'recon_rejected'], ['failed', 'recon_failed'], ['cancelled', 'recon_cancelled']] as const) {
      expect([k, await payoutOf(P[k].id)]).toEqual([k, expect.objectContaining({ s: 'reversed', fc: code })]);
      expect([k, await effects(P[k].id)]).toEqual([k, [`payout-reverse:${A}:0`]]);
      expect([k, await auditCount(P[k].id, 'payout.reversed')]).toEqual([k, 1]);
    }
    expect((await payoutOf(P.rejected.id)).g).toBe(`sbx_payout_${P.rejected.key}`);
    // one payout.reconciled row (system) per settled payout
    for (const k of ['processedNoId', 'reversed', 'rejected', 'failed', 'cancelled']) expect([k, await auditCount(P[k].id, 'payout.reconciled')]).toEqual([k, 1]);
    const row = (await admin.query(`SELECT actor_user_id, actor_role, new_value FROM audit_log WHERE entity_id=$1 AND action='payout.reconciled'`, [P.processedNoId.id])).rows[0];
    expect(row).toEqual({ actor_user_id: null, actor_role: 'system', new_value: { status: 'success', providerStatus: 'processed', gatewayIdRecorded: true, via: 'reconciliation' } });

    // found pending → the provider id is stored, still processing; found queued with an id → nothing written at all
    expect(await payoutOf(P.pendingNoId.id)).toMatchObject({ s: 'processing', g: `sbx_payout_${P.pendingNoId.key}` });
    const q = await payoutOf(P.queuedWithId.id);
    expect(q).toMatchObject({ s: 'processing', g: `pout_f19_q_${T.slice(0, 6)}` });
    expect(Date.now() - new Date(q.updated_at).getTime()).toBeGreaterThan(60 * H * 60_000);   // its clock was not touched
    // not_found → unchanged (never failed, never re-sent); escalated ONCE at 24 h, never before
    for (const k of ['notFoundOld', 'notFoundYoung']) {
      const p = await payoutOf(P[k].id);
      expect([k, p.s, p.g, p.fc]).toEqual([k, 'processing', null, null]);
      expect([k, await effects(P[k].id)]).toEqual([k, []]);
    }
    expect(await auditCount(P.notFoundOld.id, 'payout.recon_escalated')).toBe(1);
    expect(await unresolvedEvents(P.notFoundOld.id)).toEqual([{ v: 1, payoutId: P.notFoundOld.id, reason: 'not_found_at_provider', hoursInProcessing: 30 }]);
    expect(await auditCount(P.notFoundYoung.id, 'payout.recon_escalated')).toBe(0);
    expect(await unresolvedEvents(P.notFoundYoung.id)).toEqual([]);
    // unknown → unchanged
    expect(await payoutOf(P.unknown.id)).toMatchObject({ s: 'processing', g: `pout_f19_unk_${T.slice(0, 6)}`, fc: null });
    expect(await effects(P.unknown.id)).toEqual([]);
    // inside the grace: untouched, and the provider was never asked about it
    expect(await payoutOf(P.early.id)).toMatchObject({ s: 'processing', g: null });
    expect(statusCalls).not.toContain(P.early.key);
    for (const k of Object.keys(P).filter((x) => x !== 'early')) expect([k, statusCalls.includes(P[k].key)]).toEqual([k, true]);
    expect(createSpy).not.toHaveBeenCalled();
  });

  it('a re-run changes nothing: no second posting, no second audit row, no second escalation', async () => {
    const before = await Promise.all(Object.values(P).map(async (p) => [await payoutOf(p.id), await effects(p.id)]));
    await clock.tick(countingRelay());
    expect(await Promise.all(Object.values(P).map(async (p) => [await payoutOf(p.id), await effects(p.id)]))).toEqual(before);
    for (const k of ['processedNoId', 'reversed', 'rejected']) expect(await auditCount(P[k].id, 'payout.reconciled')).toBe(1);
    expect(await auditCount(P.notFoundOld.id, 'payout.recon_escalated')).toBe(1);
    expect((await unresolvedEvents(P.notFoundOld.id)).length).toBe(1);
    expect(createSpy).not.toHaveBeenCalled();
  });

  it('reconciliation first, then the webhook: exactly ONE wallet effect (processed and failed)', async () => {
    const ok = await processing({ ageMin: 2 * H, gw: `pout_f19_r1_${T.slice(0, 6)}`, answer: 'processed' });
    const bad = await processing({ ageMin: 2 * H, gw: `pout_f19_r2_${T.slice(0, 6)}`, answer: 'failed' });
    expect(await svc.reconcile(T, ok.id)).toEqual({ outcome: 'settled', status: 'success' });
    expect(await svc.reconcile(T, bad.id)).toEqual({ outcome: 'settled', status: 'reversed' });
    expect(await deliver('payout.processed', `pout_f19_r1_${T.slice(0, 6)}`)).toMatchObject({ payoutId: ok.id, status: 'success' });
    expect(await deliver('payout.failed', `pout_f19_r2_${T.slice(0, 6)}`)).toMatchObject({ payoutId: bad.id, status: 'reversed' });
    expect(await deliver('payout.reversed', `pout_f19_r2_${T.slice(0, 6)}`)).toMatchObject({ payoutId: bad.id, status: 'reversed' });
    expect(await effects(ok.id)).toEqual([`payout-exec:${AMOUNT}:0`]);
    expect(await effects(bad.id)).toEqual([`payout-reverse:${AMOUNT}:0`]);
    expect(await auditCount(bad.id, 'payout.reversed')).toBe(1);
  });

  it('the webhook first, then reconciliation: exactly ONE wallet effect; reconciliation does not even ask the provider', async () => {
    const ok = await processing({ ageMin: 2 * H, gw: `pout_f19_r3_${T.slice(0, 6)}`, answer: 'processed' });
    const rev = await processing({ ageMin: 2 * H, gw: `pout_f19_r4_${T.slice(0, 6)}`, answer: 'reversed' });
    expect(await deliver('payout.processed', `pout_f19_r3_${T.slice(0, 6)}`)).toMatchObject({ payoutId: ok.id, status: 'success' });
    expect(await deliver('payout.reversed', `pout_f19_r4_${T.slice(0, 6)}`)).toMatchObject({ payoutId: rev.id, status: 'reversed' });
    statusCalls.length = 0;
    expect(await svc.reconcile(T, ok.id)).toEqual({ outcome: 'skipped' });
    expect(await svc.reconcile(T, rev.id)).toEqual({ outcome: 'skipped' });
    await clock.tick(countingRelay());
    expect(statusCalls.filter((k) => k === ok.key || k === rev.key)).toEqual([]);
    expect(await effects(ok.id)).toEqual([`payout-exec:${AMOUNT}:0`]);
    expect(await effects(rev.id)).toEqual([`payout-reverse:${AMOUNT}:0`]);
    expect(await auditCount(ok.id, 'payout.reconciled') + await auditCount(rev.id, 'payout.reconciled')).toBe(0);
    expect(createSpy).not.toHaveBeenCalled();
  });

  it('the kv_relay candidate read, as kv_relay: processing past the grace only, oldest first', async () => {
    const c = await relay.connect();
    try {
      await c.query('BEGIN READ ONLY');
      const tx = { query: (sql: string, p?: unknown[]) => c.query(sql, p as never[]) as never, tenantId: '', userId: 'system' };
      const ids = (await repo.findStaleProcessing(tx as never, 30, 10_000)).filter((x) => x.tenantId === T).map((x) => x.id);
      await c.query('ROLLBACK');
      // pendingNoId left the list: storing its provider id restarted its clock (F19-5); early is still inside the grace
      expect(ids).toEqual([P.queuedWithId.id, P.unknown.id, P.notFoundOld.id, P.notFoundYoung.id]);
    } finally { c.release(); }
  });
});
