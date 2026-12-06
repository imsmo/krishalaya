// src/__tests__/follow22-owner-notice.integration.spec.ts · PC-56 FOLLOW-22 — A FAILED LOAN OR CO-OP PAYOUT REACHES ITS OWNER AND READS
// TRUTHFULLY (integration).
//
// MONEY-ADJACENT (Law 9): words only; the wallet is the real one and must not move for a loan / co-op payout. Over the database the harness
// builds from the real chain (0001–0277 + seeds), the REAL PayoutService (executor), webhook handler and reconciliation service, an
// in-memory provider stub (no network). Rows are written by each producer's own code (as in FOLLOW-21's spec).
//   N-1 · who is told, resolved as kv_app in the settling transaction:
//     a loan → the tenant's live holders of payout.approve (role ∪ live grant − live deny; never suspended, never another tenant);
//     a co-op run → its live tenant_admins; an unidentified payout → no tenant member, ONE ops audit row; a member's withdrawal → nobody.
//     The fan-out over the real outbox rows sends exactly to them; the six templates are servable.
//   N-2 · the payee DTO, the organisation console and the member desk read `not_paid` for a failed loan / co-op payout and `reversed` for a
//     member's failed withdrawal.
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
import { PayoutBatchRepository } from '../modules/payments/repositories/payout-batch.repository';
import { ownerReplanRecipients } from '../modules/payments/repositories/payout-owner-recipients.repository';
import { PayoutService } from '../modules/payments/services/payout.service';
import { PaymentsPublisher } from '../modules/payments/events/payments.publisher';
import { RazorpayPayoutWebhookHandler } from '../modules/payments/events/handlers/razorpay-webhook.handler';
import { PayoutReconciliationService } from '../modules/payments/services/payout-reconciliation.service';
import { PayoutConsoleReadModel } from '../modules/payments/read-models/payout-console.read-model';
import { MemberDetailReadModel } from '../modules/identity/read-models/member-detail.read-model';
import { PayoutGateway, ProviderPayoutStatus } from '../modules/payments/gateway/payout-gateway.port';
import { PAYOUT_RECON_GRACE_MINUTES } from '../modules/payments/domain/payout-recon';
import { OWNER_RECIPIENTS, PAYOUT_OWNER_REPLAN_EVENT, PAYOUT_OWNER_REPLAN_OPS_AUDIT } from '../modules/payments/domain/payout-settlement';
import { LoanDisbursementRepository } from '../modules/fintech/repositories/loan-disbursement.repository';
import { CoopPayoutRepository } from '../modules/memberships/repositories/coop-payout.repository';
import { NOTIFICATION_EVENT_MAP } from '../modules/communication/events/notification-event-map';
import { DomainEventFanoutHandler } from '../modules/communication/events/handlers/domain-event-fanout.handler';

const APP_URL = process.env.DATABASE_URL;
const ADMIN_URL = process.env.DATABASE_ADMIN_URL;
const run = APP_URL && ADMIN_URL ? describe : describe.skip;
/** A random value made at run time for a setting AppConfig requires (nothing real is signed with it). */
const fresh = () => randomBytes(24).toString('hex');

type Producer = 'member' | 'loan' | 'coop';
type Path = 'executor' | 'webhook' | 'recon';

run('PC-56 FOLLOW-22 · the owner notice reaches the owner, and a failed loan / co-op payout reads "not paid" (integration, stub provider, no network)', () => {
  let admin: Pool; let pools: PgPoolProvider; let uow: PgUnitOfWork; let wallet: InProcessWalletClient; let repo: PayoutRepository;
  let payouts: PayoutService; let webhook: RazorpayPayoutWebhookHandler; let recon: PayoutReconciliationService;
  let loans: LoanDisbursementRepository; let coops: CoopPayoutRepository; let consoleRm: PayoutConsoleReadModel; let memberRm: MemberDetailReadModel;
  const T = randomUUID(); const OTHER = randomUUID(); const payee = randomUUID(); const bank = randomUUID();
  // the people: A an admin; B an admin who is DENIED payout.approve; C a SUSPENDED admin; G a farmer GRANTED payout.approve (a live
  // override); X a farmer whose grant EXPIRED; R an admin whose role is no longer active; O another tenant's admin.
  const A = randomUUID(); const B = randomUUID(); const C = randomUUID(); const G = randomUUID(); const X = randomUUID(); const R = randomUUID(); const O = randomUUID();
  const sorted = (xs: string[]) => [...xs].sort();
  // FOLLOW-23 N-1 (F22-6): a loan's rule is payout.approve OR loan.manage, each resolved on its own. B is DENIED payout.approve but holds
  // loan.manage by its tenant_admin role (no deny of that), so the lending desk notice now reaches B too; G still by its payout.approve grant.
  const LOAN_PEOPLE = sorted([A, B, G]); const COOP_PEOPLE = sorted([A, B]);
  const AMOUNT = 22700n;

  // ---- the in-memory provider ---------------------------------------------------------------------------------------------------------
  const answers = new Map<string, { create: 'success' | 'failed' | 'processing'; status?: ProviderPayoutStatus }>();
  const gateway: PayoutGateway = {
    providerCode: 'razorpayx',
    createPayout: async (i) => {
      const a = answers.get(i.payoutId);
      if (!a) throw new Error('no answer staged');
      return { gatewayPayoutId: `pout_f22_${i.payoutId}`, status: a.create, ...(a.create === 'failed' ? { failureCode: 'invalid_account' } : {}) };
    },
    getPayoutStatus: async (ref) => {
      const a = answers.get(ref.referenceId);
      return a?.status ? { outcome: 'found', gatewayPayoutId: `pout_f22_${ref.referenceId}`, status: a.status } : { outcome: 'unknown', reason: 'unstaged' };
    },
  };
  const deliver = async (event: 'payout.processed' | 'payout.reversed', payoutId: string) => {
    const raw = JSON.stringify({ entity: 'event', event, id: `evt_${randomUUID()}`,
      payload: { payout: { entity: { id: `pout_f22_${payoutId}`, entity: 'payout', reference_id: payoutId, status: event.split('.')[1], notes: { tenant_id: T, payout_id: payoutId } } } } });
    return webhook.ingest(raw, webhook.sign(raw));
  };

  // ---- the producers (their own statements) -------------------------------------------------------------------------------------------
  const produce = async (producer: Producer): Promise<string> => {
    if (producer === 'member') {
      await uow.run(T, async (tx) => {
        await wallet.post(tx, { tenantId: T, txnType: 'order_payment', idempotencyKey: `fund:${randomUUID()}`,
          legs: [ { account: userMain(payee, 'INR'), amountMinor: AMOUNT }, { account: platform(PlatformAccount.Gateway, 'INR'), amountMinor: -AMOUNT } ] });
      }, { userId: 'system' });
      const r = await payouts.requestPayout(T, payee, `idem-${randomUUID()}`, { amountMinor: AMOUNT.toString(), bankAccountId: bank, purpose: 'settlement', currencyCode: 'INR' } as any);
      return r.payoutId as string;
    }
    const id = uuidv7(); const batchId = uuidv7(); const runId = uuidv7();
    await uow.run(T, async (tx) => {
      if (producer === 'loan') {
        await loans.insertBatch(tx, { id: batchId, tenantId: T, totalMinor: AMOUNT.toString(), count: 1 });
        await loans.insertPayout(tx, { id, tenantId: T, userId: payee, bankAccountId: bank, runId, applicationId: uuidv7(), amountMinor: AMOUNT.toString(), currencyCode: 'INR', batchId });
      } else {
        await coops.insertBatch(tx, { id: batchId, tenantId: T, batchType: 'coop_dividend', totalMinor: AMOUNT.toString(), count: 1 });
        await coops.insertPayout(tx, { id, tenantId: T, userId: payee, bankAccountId: bank, purposeCode: 'dividend', runId, amountMinor: AMOUNT.toString(), currencyCode: 'INR', batchId });
      }
    }, { userId: payee });
    return id;
  };
  /** Owner-only fixture moves (triggers off for this one statement — the house fixture pattern). */
  const asOwner = async (sql: string, params: unknown[]) => {
    const c = await admin.connect();
    try {
      await c.query('BEGIN'); await c.query(`SET LOCAL session_replication_role = replica`);
      await c.query(sql, params); await c.query('COMMIT');
    } catch (e) { await c.query('ROLLBACK').catch(() => undefined); throw e; } finally { c.release(); }
  };
  const settleFailure = async (id: string, path: Path) => {
    await asOwner(`UPDATE payouts SET status = 'processing', updated_at = now() WHERE id = $1`, [id]);
    if (path === 'executor') { answers.set(id, { create: 'failed' }); return payouts.execute(T, id); }
    answers.set(id, { create: 'processing' });
    await payouts.execute(T, id);
    if (path === 'webhook') return deliver('payout.reversed', id);
    answers.set(id, { create: 'processing', status: 'reversed' });
    await asOwner(`UPDATE payouts SET updated_at = now() - make_interval(mins => $2) WHERE id = $1`, [id, PAYOUT_RECON_GRACE_MINUTES + 5]);
    return recon.reconcile(T, id);
  };
  const settleSuccess = async (id: string) => {
    await asOwner(`UPDATE payouts SET status = 'processing', updated_at = now() WHERE id = $1`, [id]);
    answers.set(id, { create: 'success' });
    return payouts.execute(T, id);
  };

  const notices = async (id: string) => (await admin.query(
    `SELECT id, tenant_id, payload FROM outbox_events WHERE tenant_id = $1 AND aggregate_id = $2 AND event_type = $3`, [T, id, PAYOUT_OWNER_REPLAN_EVENT])).rows;
  const opsAudits = async (id: string) => (await admin.query(
    `SELECT actor_user_id, new_value FROM audit_log WHERE tenant_id = $1 AND entity_type = 'payout' AND entity_id = $2 AND action = $3`, [T, id, PAYOUT_OWNER_REPLAN_OPS_AUDIT])).rows;
  const statusOf = async (id: string) => (await admin.query(`SELECT status::text AS s FROM payouts WHERE id = $1`, [id])).rows[0].s;
  const payeeBalance = async () => (await admin.query(
    `SELECT COALESCE(SUM(e.amount_minor), 0)::text AS b FROM ledger_entries e JOIN wallet_accounts a ON a.id = e.account_id
      WHERE a.owner_kind = 'user' AND a.owner_user_id = $1`, [payee])).rows[0].b;
  /** Run the REAL fan-out handler over an outbox row; returns who it would notify. */
  const fanout = async (row: { id: string; tenant_id: string; payload: Record<string, unknown> }) => {
    const sent: string[][] = [];
    const entry = NOTIFICATION_EVENT_MAP.find((e) => e.outboxType === PAYOUT_OWNER_REPLAN_EVENT)!;
    await new DomainEventFanoutHandler(entry, { fanout: async (_tx: unknown, f: { recipients: string[]; eventCode: string }) => { sent.push([f.eventCode, ...f.recipients]); } } as never)
      .handle({ id: row.id, tenantId: row.tenant_id, payload: row.payload } as never, {} as never);
    return sent;
  };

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
    wallet = new InProcessWalletClient(new LedgerRepository());
    payouts = new PayoutService(uow, outbox, new PgIdempotencyService(pools), new PromMetrics(), wallet, gateway, audit, repo);
    webhook = new RazorpayPayoutWebhookHandler(uow, new PgIdempotencyService(pools), new PromMetrics(), wallet, audit, repo, new PaymentsPublisher(outbox), cfg);
    recon = new PayoutReconciliationService(uow, gateway, repo, webhook, audit, outbox);
    consoleRm = new PayoutConsoleReadModel(new PayoutBatchRepository(pools), {} as never);
    memberRm = new MemberDetailReadModel(replica);

    await makeTenant(admin, T, 'F22'); await makeTenant(admin, OTHER, 'F22O');
    for (const u of [payee, A, B, C, G, X, R, O]) await makeUser(admin, u);
    const role = async (u: string, t: string, code: string, active = true) => (await admin.query(
      `INSERT INTO user_tenant_roles (id, user_id, tenant_id, role_id, kyc_status, is_active)
       SELECT gen_random_uuid(), $1, $2, r.id, 'verified', $4 FROM roles r WHERE r.code = $3 RETURNING id`, [u, t, code, active])).rows[0].id as string;
    await role(payee, T, 'farmer');
    await role(A, T, 'tenant_admin');
    const bUtr = await role(B, T, 'tenant_admin');
    await role(C, T, 'tenant_admin');
    const gUtr = await role(G, T, 'farmer');
    const xUtr = await role(X, T, 'farmer');
    await asOwner(`UPDATE user_tenant_roles SET is_active = false WHERE id = $1`, [await role(R, T, 'tenant_admin')]);
    await role(O, OTHER, 'tenant_admin');
    // B: a live DENY of payout.approve (a deny needs no checker)
    await admin.query(`INSERT INTO staff_permission_overrides (user_tenant_role_id, permission_code, is_granted, reason) VALUES ($1, 'payout.approve', false, 'FOLLOW-22 fixture: denied')`, [bUtr]);
    // G: a live GRANT; X: an EXPIRED grant (a grant needs a confirmed checker proposal, so these two are fixture rows, triggers off)
    await asOwner(`INSERT INTO staff_permission_overrides (user_tenant_role_id, permission_code, is_granted, reason, granted_at) VALUES ($1, 'payout.approve', true, 'FOLLOW-22 fixture: granted', now())`, [gUtr]);
    await asOwner(`INSERT INTO staff_permission_overrides (user_tenant_role_id, permission_code, is_granted, reason, granted_at, expires_at) VALUES ($1, 'payout.approve', true, 'FOLLOW-22 fixture: expired', now() - interval '2 days', now() - interval '1 day')`, [xUtr]);
    // C: suspended by A
    await admin.query(`INSERT INTO tenant_member_suspensions (tenant_id, user_id, reason, suspended_by) VALUES ($1, $2, 'FOLLOW-22 fixture: a suspended admin', $3)`, [T, C, A]);
    await admin.query(`INSERT INTO bank_accounts (id, user_id, tenant_id, account_kind, account_last4, ifsc, holder_name, vault_ref) VALUES ($1,$2,$3,'bank','2277','TEST0000277','Payee','fa_f22')`,
      [bank, payee, T]);
    await markBankVerified(admin, bank, T);
  }, 60_000);

  afterAll(async () => {
    await admin?.query(`UPDATE payouts SET status='success' WHERE tenant_id=$1 AND status='processing'`, [T]).catch(() => undefined);
    await pools?.onModuleDestroy(); await admin?.end();
  });

  // ---- N-1 · the people -----------------------------------------------------------------------------------------------------------------
  it('as kv_app under RLS: a loan → the live holders of payout.approve (role ∪ live grant − deny; not suspended, not expired, not inactive, not another tenant); a co-op → the live tenant_admins', async () => {
    const got = await uow.run(T, async (tx) => ({
      loan: await ownerReplanRecipients(tx, T, OWNER_RECIPIENTS.tenant_lending_desk!),
      coop: await ownerReplanRecipients(tx, T, OWNER_RECIPIENTS.coop_admin!),
    }), { userId: 'system' });
    expect(got).toEqual({ loan: LOAN_PEOPLE, coop: COOP_PEOPLE });
  });
  it('the same answer with RLS OUT of the way (the owner): the query names the tenant itself, so another tenant\'s admin is never told', async () => {
    const c = await admin.connect();
    try {
      const tx = { query: (sql: string, p?: unknown[]) => c.query(sql, p) } as never;
      expect(await ownerReplanRecipients(tx, T, OWNER_RECIPIENTS.tenant_lending_desk!)).toEqual(LOAN_PEOPLE);
      expect(await ownerReplanRecipients(tx, T, OWNER_RECIPIENTS.coop_admin!)).toEqual(COOP_PEOPLE);
      expect(await ownerReplanRecipients(tx, OTHER, OWNER_RECIPIENTS.coop_admin!)).toEqual([O]);
    } finally { c.release(); }
  });

  it.each(['executor', 'webhook', 'recon'] as const)('a LOAN that fails by the %s → ONE notice naming the lending desk; the fan-out sends payout.owner_replan to exactly them; no wallet move', async (path) => {
    const id = await produce('loan'); const before = await payeeBalance();
    await settleFailure(id, path);
    expect(await statusOf(id)).toBe('reversed');
    const n = await notices(id);
    expect(n).toHaveLength(1);
    expect(n[0].payload).toMatchObject({ producer: 'loan_disbursement', owner: 'tenant_lending_desk', outcome: 'failure', walletLegs: 0, recipientUserIds: LOAN_PEOPLE });
    expect(await fanout(n[0])).toEqual([['payout.owner_replan', ...LOAN_PEOPLE]]);
    expect(await opsAudits(id)).toEqual([]);
    expect(await payeeBalance()).toBe(before);
  });
  it.each(['executor', 'webhook', 'recon'] as const)('a CO-OP run payout that fails by the %s → ONE notice naming the co-op\'s admins', async (path) => {
    const id = await produce('coop');
    await settleFailure(id, path);
    const n = await notices(id);
    expect(n).toHaveLength(1);
    expect(n[0].payload).toMatchObject({ producer: 'coop_run', owner: 'coop_admin', recipientUserIds: COOP_PEOPLE });
    expect(await fanout(n[0])).toEqual([['payout.owner_replan', ...COOP_PEOPLE]]);
  });
  it('a loan / co-op payout that SUCCEEDS → no notice', async () => {
    for (const p of ['loan', 'coop'] as const) { const id = await produce(p); await settleSuccess(id); expect(await notices(id)).toEqual([]); }
  });
  it.each(['executor', 'webhook'] as const)('a MEMBER withdrawal that fails by the %s → no owner notice, no ops audit (its money went back to the member)', async (path) => {
    const id = await produce('member'); const before = BigInt(await payeeBalance());
    await settleFailure(id, path);
    expect(await notices(id)).toEqual([]);
    expect(await opsAudits(id)).toEqual([]);
    expect(BigInt(await payeeBalance())).toBe(before + AMOUNT);
  });
  it('an UNIDENTIFIED payout that fails → the outbox event names NO tenant member and the fan-out sends nothing; ONE ops audit row (actor system, no amount)', async () => {
    const id = await produce('member');
    await asOwner(`UPDATE payouts SET ledger_txn_id = NULL WHERE id = $1`, [id]);   // a member-shaped key without its reservation link → unidentified
    await settleFailure(id, 'webhook');
    const n = await notices(id);
    expect(n).toHaveLength(1);
    expect(n[0].payload).toMatchObject({ producer: 'unidentified', owner: 'platform_ops', recipientUserIds: [] });
    expect(await fanout(n[0])).toEqual([]);
    const a = await opsAudits(id);
    expect(a).toHaveLength(1);
    expect(a[0].new_value).toEqual({ producer: 'unidentified', outcome: 'failure', failureCode: expect.any(String), via: 'webhook' });
    expect(JSON.stringify(a[0].new_value)).not.toMatch(/amount/i);
  });
  it('the six templates are servable: push + in-app × en / gu / hi, approved serving versions, no variable', async () => {
    const rows = (await admin.query(
      `SELECT t.channel || '/' || t.language_code AS k, t.body FROM notification_templates t
         JOIN notification_template_versions v ON v.id = t.serving_version_id AND v.lifecycle = 'approved'
        WHERE t.event_code = 'payout.owner_replan' AND t.tenant_id IS NULL AND t.is_active AND t.deleted_at IS NULL ORDER BY 1`)).rows;
    expect(rows.map((r) => r.k)).toEqual(['inapp/en', 'inapp/gu', 'inapp/hi', 'push/en', 'push/gu', 'push/hi']);
    for (const r of rows) expect(r.body).not.toMatch(/\{\{/);
  });

  // ---- N-2 · the truthful word ----------------------------------------------------------------------------------------------------------
  it('the payee DTO, the organisation console and the member desk: a failed loan / co-op payout reads not_paid; a member\'s failed withdrawal reads reversed', async () => {
    const l = await produce('loan'); await settleFailure(l, 'webhook');
    const c = await produce('coop'); await settleFailure(c, 'executor');
    const m = await produce('member'); await settleFailure(m, 'webhook');
    const want = { [l]: ['not_paid', false], [c]: ['not_paid', false], [m]: ['reversed', true] } as Record<string, [string, boolean]>;

    const mine = (await payouts.list(T, payee, { limit: 200 })).items.filter((i) => i.id in want);
    expect(mine).toHaveLength(3);
    for (const i of mine) { expect(i.status).toBe('reversed'); expect([i.displayStatus, i.moneyReturned]).toEqual(want[i.id]); }
    expect((await payouts.getById(T, { userId: payee, canModerate: false }, l)).displayStatus).toBe('not_paid');

    const q = (await consoleRm.queue(T, { tab: 'reversed_cancelled', limit: 200 })).items.filter((i) => i.id in want);
    expect(q).toHaveLength(3);
    for (const i of q) expect([i.displayStatus, i.moneyReturned]).toEqual(want[i.id]);

    const act = await (memberRm as any).activity(T, payee, 200) as Array<{ kind: string; status: string }>;
    const words = act.filter((a) => a.kind === 'payout').map((a) => a.status);
    expect(words).toContain('not_paid');
    expect(words).not.toContain('refunded');
  });
});
