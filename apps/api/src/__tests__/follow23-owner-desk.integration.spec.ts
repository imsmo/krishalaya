// src/__tests__/follow23-owner-desk.integration.spec.ts · PC-56 FOLLOW-23 — THE OWNER NOTICE REACHES THE LENDING DESK, CANNOT BE MUTED,
// AND A CO-OP RUN'S FAILED LINE READS "NOT PAID" (integration).
//
// MONEY-ADJACENT (Law 9): words and recipients only; the wallet is the real one and must not move for a loan / co-op payout. Over the
// database the harness builds from the real chain (0001–0278 + seeds), the REAL PayoutService (executor), an in-memory provider stub (no
// network), the REAL notification fan-out (NotificationService + DomainEventFanoutHandler, noop gateways).
//   N-1 · a loan's notice reaches every live holder of payout.approve OR loan.manage, each permission resolved on its own (a deny of one
//         never hides the other), ONCE per person; never a suspended member, never another tenant;
//   N-2 · 0278 applied: the catalogue row is locked; a recipient who OPTED OUT of both channels (rows written before the lock) still
//         receives the notice — the fan-out ignores the opt-out of a locked event;
//   N-5 · a co-op run's failed line reads `not_paid` in `getRun().lines[].displayStatus`; its `status` is still `reversed`.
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
import { FlagsService } from '../core/feature-flags/flags.service';
import { InMemoryCacheService } from '../core/cache/cache.service.in-memory';
import { uuidv7 } from '../core/database/uuid.util';
import { PayoutRepository } from '../modules/payments/repositories/payout.repository';
import { ownerReplanRecipients } from '../modules/payments/repositories/payout-owner-recipients.repository';
import { PayoutService } from '../modules/payments/services/payout.service';
import { PayoutGateway } from '../modules/payments/gateway/payout-gateway.port';
import { OWNER_RECIPIENTS, PAYOUT_OWNER_REPLAN_EVENT } from '../modules/payments/domain/payout-settlement';
import { LoanDisbursementRepository } from '../modules/fintech/repositories/loan-disbursement.repository';
import { CoopPayoutRepository } from '../modules/memberships/repositories/coop-payout.repository';
import { NOTIFICATION_EVENT_MAP } from '../modules/communication/events/notification-event-map';
import { DomainEventFanoutHandler } from '../modules/communication/events/handlers/domain-event-fanout.handler';
import { NoopNotificationGateway } from '../modules/communication/gateway/noop.gateway';
import { NoopPushSender } from '../modules/communication/gateway/noop-push.sender';
import { PushDeviceRepository } from '../modules/communication/repositories/push-device.repository';
import { NotificationEventRepository } from '../modules/communication/repositories/notification-event.repository';
import { NotificationTemplateRepository } from '../modules/communication/repositories/notification-template.repository';
import { NotificationPreferenceRepository } from '../modules/communication/repositories/notification-preference.repository';
import { QuietHoursRepository } from '../modules/communication/repositories/quiet-hours.repository';
import { NotificationRepository } from '../modules/communication/repositories/notification.repository';
import { NotificationService } from '../modules/communication/services/notification.service';

const APP_URL = process.env.DATABASE_URL;
const ADMIN_URL = process.env.DATABASE_ADMIN_URL;
const run = APP_URL && ADMIN_URL ? describe : describe.skip;
/** A random value made at run time for a setting AppConfig requires (nothing real is signed with it). */
const fresh = () => randomBytes(24).toString('hex');

run('PC-56 FOLLOW-23 · the lending desk is told, the notice cannot be muted, a co-op line reads "not paid" (integration, stub provider, no network)', () => {
  let admin: Pool; let pools: PgPoolProvider; let uow: PgUnitOfWork; let payouts: PayoutService;
  let loans: LoanDisbursementRepository; let coops: CoopPayoutRepository; let spine: NotificationService;
  const T = randomUUID(); const OTHER = randomUUID(); const payee = randomUUID(); const bank = randomUUID();
  // the people:
  //   A  tenant_admin — holds BOTH payout.approve and loan.manage by role → told ONCE;
  //   K  banker — loan.manage only (by role) → told;
  //   D  tenant_admin DENIED payout.approve → still holds loan.manage → told;
  //   E  banker DENIED loan.manage → holds neither → NOT told;
  //   F  farmer with a live GRANT of loan.manage → told;
  //   S  banker, SUSPENDED → not told;   P  farmer, neither → not told;   O  another tenant's banker → not told.
  const A = randomUUID(); const K = randomUUID(); const D = randomUUID(); const E = randomUUID(); const F = randomUUID();
  const S = randomUUID(); const P = randomUUID(); const O = randomUUID();
  const LOAN_PEOPLE = [A, D, F, K].sort();
  const AMOUNT = 23400n;

  const answers = new Map<string, 'success' | 'failed'>();
  const gateway: PayoutGateway = {
    providerCode: 'razorpayx',
    createPayout: async (i) => {
      const a = answers.get(i.payoutId); if (!a) throw new Error('no answer staged');
      return { gatewayPayoutId: `pout_f23_${i.payoutId}`, status: a, ...(a === 'failed' ? { failureCode: 'invalid_account' } : {}) };
    },
    getPayoutStatus: async () => ({ outcome: 'unknown', reason: 'unstaged' }),
  };
  const asOwner = async (sql: string, params: unknown[]) => {
    const c = await admin.connect();
    try {
      await c.query('BEGIN'); await c.query(`SET LOCAL session_replication_role = replica`);
      await c.query(sql, params); await c.query('COMMIT');
    } catch (e) { await c.query('ROLLBACK').catch(() => undefined); throw e; } finally { c.release(); }
  };
  const produce = async (producer: 'loan' | 'coop', runId = uuidv7()): Promise<string> => {
    const id = uuidv7(); const batchId = uuidv7();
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
  const fail = async (id: string) => {
    await asOwner(`UPDATE payouts SET status = 'processing', updated_at = now() WHERE id = $1`, [id]);
    answers.set(id, 'failed');
    await payouts.execute(T, id);
  };
  const notices = async (id: string) => (await admin.query(
    `SELECT id, tenant_id, payload FROM outbox_events WHERE tenant_id = $1 AND aggregate_id = $2 AND event_type = $3`, [T, id, PAYOUT_OWNER_REPLAN_EVENT])).rows;
  const payeeBalance = async () => (await admin.query(
    `SELECT COALESCE(SUM(e.amount_minor), 0)::text AS b FROM ledger_entries e JOIN wallet_accounts a ON a.id = e.account_id
      WHERE a.owner_kind = 'user' AND a.owner_user_id = $1`, [payee])).rows[0].b;
  /** The REAL fan-out over an outbox row, in a tenant transaction (the relay's shape). */
  const fanout = async (row: { id: string; tenant_id: string; payload: Record<string, unknown> }) => {
    const entry = NOTIFICATION_EVENT_MAP.find((e) => e.outboxType === PAYOUT_OWNER_REPLAN_EVENT)!;
    await uow.run(T, (tx) => new DomainEventFanoutHandler(entry, spine).handle({ id: row.id, tenantId: row.tenant_id, payload: row.payload } as never, tx), { userId: 'system' });
  };
  const sent = async (users: string[]) => (await admin.query(
    `SELECT user_id::text AS u, channel::text AS ch, status::text AS s, suppressed_reason AS r FROM notifications
      WHERE tenant_id = $1 AND event_code = 'payout.owner_replan' AND user_id = ANY($2::uuid[]) ORDER BY 1, 2`, [T, users])).rows;

  beforeAll(async () => {
    admin = new Pool({ connectionString: ADMIN_URL });
    const cfg = new AppConfig({ NODE_ENV: 'test', DATABASE_URL: APP_URL, JWT_ACCESS_SECRET: fresh(), AUTH_HASH_PEPPER: fresh(), SHARD_COUNT: '1', SANDBOX_WEBHOOK_SECRET: fresh() });
    pools = new PgPoolProvider(cfg);
    const shards = new ShardRouter(cfg);
    uow = new PgUnitOfWork(pools, shards);
    const replica = new PgReadReplicaProvider(pools, shards) as any;
    loans = new LoanDisbursementRepository(replica);
    coops = new CoopPayoutRepository(replica);
    const metrics = new PromMetrics();
    payouts = new PayoutService(uow, new PgOutboxWriter(), new PgIdempotencyService(pools), metrics, new InProcessWalletClient(new LedgerRepository()),
      gateway, new AuditWriter(pools), new PayoutRepository(replica));
    spine = new NotificationService(uow, new PgOutboxWriter(), metrics, new NoopNotificationGateway(cfg), new NoopPushSender(false),
      new PushDeviceRepository(replica), new NotificationEventRepository(replica), new NotificationTemplateRepository(replica),
      new NotificationPreferenceRepository(replica), new QuietHoursRepository(replica), new NotificationRepository(replica),
      new FlagsService(pools, new InMemoryCacheService()), () => new Date('2026-12-06T06:30:00Z'));

    await makeTenant(admin, T, 'F23'); await makeTenant(admin, OTHER, 'F23O');
    for (const u of [payee, A, K, D, E, F, S, P, O]) { await makeUser(admin, u); await admin.query(`UPDATE users SET language_code = 'en' WHERE id = $1`, [u]); }
    const role = async (u: string, t: string, code: string) => (await admin.query(
      `INSERT INTO user_tenant_roles (id, user_id, tenant_id, role_id, kyc_status, is_active)
       SELECT gen_random_uuid(), $1, $2, r.id, 'verified', true FROM roles r WHERE r.code = $3 RETURNING id`, [u, t, code])).rows[0].id as string;
    await role(payee, T, 'farmer');
    await role(A, T, 'tenant_admin');
    await role(K, T, 'banker');
    const dUtr = await role(D, T, 'tenant_admin');
    const eUtr = await role(E, T, 'banker');
    const fUtr = await role(F, T, 'farmer');
    await role(S, T, 'banker');
    await role(P, T, 'farmer');
    await role(O, OTHER, 'banker');
    // denies need no checker; a grant needs a confirmed checker proposal, so F's is a fixture row (triggers off)
    await admin.query(`INSERT INTO staff_permission_overrides (user_tenant_role_id, permission_code, is_granted, reason) VALUES ($1, 'payout.approve', false, 'FOLLOW-23 fixture: denied approve')`, [dUtr]);
    await admin.query(`INSERT INTO staff_permission_overrides (user_tenant_role_id, permission_code, is_granted, reason) VALUES ($1, 'loan.manage', false, 'FOLLOW-23 fixture: denied loans')`, [eUtr]);
    await asOwner(`INSERT INTO staff_permission_overrides (user_tenant_role_id, permission_code, is_granted, reason, granted_at) VALUES ($1, 'loan.manage', true, 'FOLLOW-23 fixture: granted loans', now())`, [fUtr]);
    await admin.query(`INSERT INTO tenant_member_suspensions (tenant_id, user_id, reason, suspended_by) VALUES ($1, $2, 'FOLLOW-23 fixture: a suspended banker', $3)`, [T, S, A]);
    // K opted OUT of both channels of the notice BEFORE it was locked (a row the preferences API now refuses to write — written directly)
    await admin.query(`INSERT INTO notification_preferences (user_id, event_code, channel, is_enabled) VALUES ($1, 'payout.owner_replan', 'push', false), ($1, 'payout.owner_replan', 'inapp', false)`, [K]);
    await admin.query(`INSERT INTO bank_accounts (id, user_id, tenant_id, account_kind, account_last4, ifsc, holder_name, vault_ref) VALUES ($1,$2,$3,'bank','2378','TEST0000278','Payee','fa_f23')`,
      [bank, payee, T]);
    await markBankVerified(admin, bank, T);
  }, 60_000);

  afterAll(async () => {
    await admin?.query(`UPDATE payouts SET status='success' WHERE tenant_id=$1 AND status='processing'`, [T]).catch(() => undefined);
    await pools?.onModuleDestroy(); await admin?.end();
  });

  // ---- N-1 ------------------------------------------------------------------------------------------------------------------------------
  it('the seeded roles: banker holds loan.manage and NOT payout.approve; tenant_admin holds both (the fixture\'s premise)', async () => {
    const held = (await admin.query(
      `SELECT r.code AS role, array_agg(rp.permission_code ORDER BY rp.permission_code) AS p FROM roles r JOIN role_permissions rp ON rp.role_id = r.id
        WHERE r.code IN ('banker', 'tenant_admin') AND rp.permission_code IN ('payout.approve', 'loan.manage') GROUP BY r.code ORDER BY 1`)).rows;
    expect(held).toEqual([{ role: 'banker', p: ['loan.manage'] }, { role: 'tenant_admin', p: ['loan.manage', 'payout.approve'] }]);
  });
  it('as kv_app under RLS: a loan → holders of payout.approve OR loan.manage, per permission, once each (not denied-of-both, not suspended, not another tenant)', async () => {
    const got = await uow.run(T, (tx) => ownerReplanRecipients(tx, T, OWNER_RECIPIENTS.tenant_lending_desk!), { userId: 'system' });
    expect(got).toEqual(LOAN_PEOPLE);
    expect(new Set(got).size).toBe(got.length);
    for (const no of [E, S, P, O, payee]) expect(got).not.toContain(no);
  });
  it('with RLS out of the way (the owner) the same answer, and the other tenant\'s banker is its own tenant\'s only lending-desk member', async () => {
    const c = await admin.connect();
    try {
      const tx = { query: (sql: string, p?: unknown[]) => c.query(sql, p) } as never;
      expect(await ownerReplanRecipients(tx, T, OWNER_RECIPIENTS.tenant_lending_desk!)).toEqual(LOAN_PEOPLE);
      expect(await ownerReplanRecipients(tx, OTHER, OWNER_RECIPIENTS.tenant_lending_desk!)).toEqual([O]);
    } finally { c.release(); }
  });

  // ---- N-1 + N-2 through the real fan-out -----------------------------------------------------------------------------------------------
  it('0278 is applied: payout.owner_replan is locked (opt-out false), lock class NULL, still important push + in-app', async () => {
    // the harness applies the chain itself (no schema_migrations bookkeeping): the row's state IS the proof that 0278 ran
    expect((await admin.query(`SELECT user_can_opt_out, opt_out_lock_class, priority::text AS p, default_channels FROM notification_events WHERE code = 'payout.owner_replan'`)).rows)
      .toEqual([{ user_can_opt_out: false, opt_out_lock_class: null, p: 'important', default_channels: ['push', 'inapp'] }]);
  });
  it('a failed LOAN payout → one notice naming the lending desk; the REAL fan-out reaches each of them once per channel — the opted-out banker included; no wallet move', async () => {
    const id = await produce('loan'); const before = await payeeBalance();
    await fail(id);
    const n = await notices(id);
    expect(n).toHaveLength(1);
    expect(n[0].payload).toMatchObject({ producer: 'loan_disbursement', owner: 'tenant_lending_desk', recipientUserIds: LOAN_PEOPLE });
    await fanout(n[0]);
    const rows = await sent([...LOAN_PEOPLE, E, S, P, O]);
    // exactly the four, each on push AND in-app, once (A holds both permissions and is told once)
    expect(rows.map((r) => `${r.u}/${r.ch}`)).toEqual(LOAN_PEOPLE.flatMap((u) => [`${u}/inapp`, `${u}/push`]));
    // K opted out of both channels; the notice is locked, so neither of K's rows is an opt-out suppression
    const k = rows.filter((r) => r.u === K);
    expect(k).toHaveLength(2);
    for (const r of k) { expect(r.r).not.toBe('opted_out'); expect(r.s).not.toBe('suppressed'); }
    // and K's rows are exactly what a member who never opted out gets
    expect(k.map((r) => [r.ch, r.s])).toEqual(rows.filter((r) => r.u === A).map((r) => [r.ch, r.s]));
    expect(await payeeBalance()).toBe(before);
  });

  // ---- N-5 ------------------------------------------------------------------------------------------------------------------------------
  it('a co-op run\'s failed line: status `reversed`, displayStatus `not_paid` (getRun)', async () => {
    const runId = uuidv7();
    // the run row is a fixture (owner, triggers and FK checks off — the house fixture pattern): getRun reads it, and its lines by reference
    await asOwner(
      `INSERT INTO coop_payout_runs (id, tenant_id, resolution_id, purpose_code, total_minor, member_count, currency_code, status, prepared_by)
       VALUES ($1, $2, $3, 'dividend', $4, 1, 'INR', 'prepared', $5)`, [runId, T, uuidv7(), AMOUNT.toString(), A]);
    const id = await produce('coop', runId);
    await fail(id);
    const r = await coops.getRun(T, runId) as { lines: Array<{ status: string; displayStatus: string }> };
    expect(r.lines.map((l) => [l.status, l.displayStatus])).toEqual([['reversed', 'not_paid']]);
  });
});
