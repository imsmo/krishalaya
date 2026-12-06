// src/__tests__/follow17b-batch-expiry.integration.spec.ts · PC-56 FOLLOW-17b E-1 — AN UNDECIDED BATCH EXPIRES; ITS PAYOUTS WAIT, UNPAID.
//
// Over the database the harness builds from the real chain (migrations 0001–0274 + seeds), `payout_batch_expiry` as seeded (OFF), switched
// on ONLY inside this spec and restored after. The clock ticks on a pool that LOGS IN AS kv_relay (the runner's role); each expiry runs as
// kv_app under RLS (the real PayoutBatchExpiryService over the real unit of work), against the real 0268 / 0273 / 0274 triggers:
//   OFF → no connection, no query, nothing expires, nothing is released;
//   ON  → an overdue pending batch (a prepared one, and a co-op run batch) expires, its payouts are released (batch_id NULL), STAY queued
//         and unpaid; one audit row each (actor NULL, role system); one `payments.payout_batch_expired` each, addressed to the maker;
//         a not-yet-due pending batch and an APPROVED batch (past its cut-off, with a payout in it) are untouched;
//   a re-run does nothing; the next prepare of that type is no longer refused by uq_payout_batch_pending; the notice is servable.
import { randomBytes, randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { makeTenant, makeUser } from '../../test/helpers/fixtures';
import { markBankVerified } from '../../test/helpers/bank-verified';
import { arrangePendingBatch, decideBatch } from '../../test/helpers/payout-batch';
import { AppConfig } from '../core/config/app-config';
import { PgPoolProvider } from '../core/database/pg-pool.provider';
import { ShardRouter } from '../core/sharding/shard-router';
import { PgUnitOfWork } from '../core/database/unit-of-work.pg';
import { PgOutboxWriter } from '../core/outbox/outbox.writer.pg';
import { AuditWriter } from '../core/audit/audit.writer';
import { InMemoryCacheService } from '../core/cache/cache.service.in-memory';
import { FlagsService } from '../core/feature-flags/flags.service';
import { cadenceOf } from '../core/jobs/clock-cadence';
import { PayoutBatchRepository } from '../modules/payments/repositories/payout-batch.repository';
import { PayoutBatchExpiryService } from '../modules/payments/services/payout-batch-expiry.service';
import { PayoutBatchExpiryClock, PAYOUT_BATCH_EXPIRY_FLAG } from '../modules/payments/jobs/payout-batch-expiry.job';
import { PayoutApprovalService } from '../modules/payments/services/payout-approval.service';
import { OrgWalletReadModel } from '../modules/payments/read-models/org-wallet.read-model';

const APP_URL = process.env.DATABASE_URL;
const ADMIN_URL = process.env.DATABASE_ADMIN_URL;
const run = APP_URL && ADMIN_URL ? describe : describe.skip;
/** A random value made at run time for a setting AppConfig requires, and for the scratch kv_relay login (nothing real is signed with it). */
const fresh = () => randomBytes(24).toString('hex');
const MIN = 60_000;

run('PC-56 FOLLOW-17b · an undecided payout batch expires at its cut-off; its payouts wait, unpaid (integration, kv_relay login, kv_app under RLS)', () => {
  let admin: Pool; let relay: Pool; let pools: PgPoolProvider; let cache: InMemoryCacheService; let flags: FlagsService;
  let clock: PayoutBatchExpiryClock; let expiry: PayoutBatchExpiryService; let approvals: PayoutApprovalService;
  let flagBefore: { is_enabled: boolean; rollout_pct: number; rules: unknown } | undefined;
  const T = randomUUID(); const maker = randomUUID(); const checker = randomUUID(); const seller = randomUUID(); const bank = randomUUID();
  let purpose = '';
  const B: Record<'due' | 'run' | 'future' | 'approved', string> = { due: randomUUID(), run: randomUUID(), future: randomUUID(), approved: randomUUID() };
  const types: Record<keyof typeof B, string> = { due: `f17b_due_${T.slice(0, 6)}`, run: `coop_f17b_${T.slice(0, 6)}`, future: `f17b_fut_${T.slice(0, 6)}`, approved: `f17b_app_${T.slice(0, 6)}` };
  const P: Record<keyof typeof B, string[]> = { due: [], run: [], future: [], approved: [] };
  const AMOUNT = 12345n;

  let relayConnects = 0;
  const countingRelay = () => ({ connect: async () => { relayConnects += 1; return relay.connect(); } }) as unknown as Pool;
  const setFlag = async (on: boolean) => {
    await admin.query(`UPDATE feature_flags SET is_enabled = $2, rollout_pct = 100, rules = '{}'::jsonb WHERE key = $1`, [PAYOUT_BATCH_EXPIRY_FLAG, on]);
    for (const k of [`flag:${PAYOUT_BATCH_EXPIRY_FLAG}`, `flagstale:${PAYOUT_BATCH_EXPIRY_FLAG}`]) await cache.del(k);
  };
  const batches = async () => (await admin.query(`SELECT id::text AS id, status FROM payout_batches WHERE id = ANY($1::uuid[])`, [Object.values(B)])).rows
    .reduce((m: Record<string, string>, r: { id: string; status: string }) => ({ ...m, [r.id]: r.status }), {});
  const statusOf = async () => { const s = await batches(); return { due: s[B.due], run: s[B.run], future: s[B.future], approved: s[B.approved] }; };
  const payoutsOf = async (ids: string[]) => (await admin.query(
    `SELECT status::text AS s, batch_id::text AS b, amount_minor::text AS a, ledger_txn_id AS l, gateway_payout_id AS g FROM payouts WHERE id = ANY($1::uuid[]) ORDER BY id`, [ids])).rows;
  const auditOf = async () => (await admin.query(
    `SELECT entity_id::text AS id, actor_user_id, actor_role, new_value FROM audit_log WHERE action = 'payout.batch_expired' AND tenant_id = $1 ORDER BY entity_id`, [T])).rows;
  const eventsOf = async () => (await admin.query(
    `SELECT aggregate_id::text AS id, tenant_id::text AS t, aggregate_type AS a, payload FROM outbox_events WHERE event_type = 'payments.payout_batch_expired' AND tenant_id = $1 ORDER BY aggregate_id`, [T])).rows;

  const newPayout = async (batch: string): Promise<string> => {
    const id = randomUUID();
    await admin.query(
      `INSERT INTO payouts (id, tenant_id, user_id, bank_account_id, purpose_id, amount_minor, currency_code, status, provider_code, idempotency_key, batch_id)
       VALUES ($1,$2,$3,$4,$5,$6,'INR','queued','razorpayx',$7,$8)`,
      [id, T, seller, bank, purpose, AMOUNT.toString(), `f17b:${id}`, batch]);
    return id;
  };

  beforeAll(async () => {
    admin = new Pool({ connectionString: ADMIN_URL });
    flagBefore = (await admin.query(`SELECT is_enabled, rollout_pct, rules FROM feature_flags WHERE key = $1`, [PAYOUT_BATCH_EXPIRY_FLAG])).rows[0];
    const relayPassword = fresh();   // hex only: safe inside the literal below
    await admin.query(`ALTER ROLE kv_relay WITH LOGIN PASSWORD '${relayPassword}'`);
    const u = new URL(APP_URL as string); u.username = 'kv_relay'; u.password = relayPassword;
    relay = new Pool({ connectionString: u.toString(), max: 2, application_name: 'follow17b-relay' });

    const cfg = new AppConfig({ NODE_ENV: 'test', DATABASE_URL: APP_URL, JWT_ACCESS_SECRET: fresh(), AUTH_HASH_PEPPER: fresh(), SHARD_COUNT: '1' });
    pools = new PgPoolProvider(cfg);
    const uow = new PgUnitOfWork(pools, new ShardRouter(cfg));
    const repo = new PayoutBatchRepository(pools);
    cache = new InMemoryCacheService();
    flags = new FlagsService(pools, cache);
    expiry = new PayoutBatchExpiryService(uow, repo, new AuditWriter(pools), new PgOutboxWriter());
    clock = new PayoutBatchExpiryClock(cadenceOf('payout-batch-expiry'), repo, expiry, flags);
    approvals = new PayoutApprovalService(uow, repo, new OrgWalletReadModel(pools));

    await makeTenant(admin, T, 'F17B');
    for (const x of [maker, checker, seller]) await makeUser(admin, x);
    await admin.query(`INSERT INTO bank_accounts (id, user_id, tenant_id, account_kind, account_last4, ifsc, holder_name, vault_ref) VALUES ($1,$2,$3,'bank','1717','TEST0000274','Payee',$4)`,
      [bank, seller, T, `fa_${bank.slice(0, 8)}`]);
    await markBankVerified(admin, bank, T);
    purpose = String((await admin.query(`SELECT id FROM lookup_values WHERE type_code='payout_purpose' AND tenant_id IS NULL AND code='settlement'`)).rows[0].id);

    const now = Date.now();
    // overdue, undecided: a maker's prepared batch, and a co-op RUN batch (every batch type expires)
    await arrangePendingBatch(admin, { id: B.due, tenant: T, maker, cutOffAt: new Date(now - 5 * MIN), executeAt: new Date(now + 25 * MIN), batchType: types.due });
    await arrangePendingBatch(admin, { id: B.run, tenant: T, maker, cutOffAt: new Date(now - 1 * MIN), executeAt: new Date(now + 60 * MIN), batchType: types.run });
    // not yet due
    await arrangePendingBatch(admin, { id: B.future, tenant: T, maker, cutOffAt: new Date(now + 60 * MIN), executeAt: new Date(now + 90 * MIN), batchType: types.future });
    // approved (signed), its cut-off long past: the executor's, never this clock's
    await arrangePendingBatch(admin, { id: B.approved, tenant: T, maker, cutOffAt: new Date(now - 30 * MIN), executeAt: new Date(now + 6 * 60 * MIN), batchType: types.approved });
    for (const k of Object.keys(B) as Array<keyof typeof B>) for (let i = 0; i < (k === 'due' ? 2 : 1); i++) P[k].push(await newPayout(B[k]));
    await decideBatch(admin, B.approved, 'approved', checker);
    await setFlag(false);   // as seeded
  }, 60000);

  afterAll(async () => {
    if (flagBefore) await admin?.query(`UPDATE feature_flags SET is_enabled = $2, rollout_pct = $3, rules = $4::jsonb WHERE key = $1`,
      [PAYOUT_BATCH_EXPIRY_FLAG, flagBefore.is_enabled, flagBefore.rollout_pct, JSON.stringify(flagBefore.rules)]).catch(() => undefined);
    await admin?.query(`UPDATE outbox_events SET status='published', published_at=now() WHERE status='pending' AND tenant_id = $1`, [T]).catch(() => undefined);
    // nothing of this suite may stay claimable by another suite's claim (an unbatched queued payout is cancelled; a batched one cannot be)
    await admin?.query(`UPDATE payouts SET status='cancelled' WHERE tenant_id = $1 AND status='queued' AND batch_id IS NULL`, [T]).catch(() => undefined);
    await relay?.end(); await pools?.onModuleDestroy(); await admin?.end();
  });

  it('the flag is seeded OFF, and the clock\'s pool logs in as kv_relay', async () => {
    expect(flagBefore).toEqual({ is_enabled: false, rollout_pct: 100, rules: {} });
    expect((await relay.query(`SELECT current_user AS u`)).rows[0].u).toBe('kv_relay');
  });

  it('OFF → no connection, no query: nothing expires, nothing is released; a second prepare of the type is refused (uq_payout_batch_pending)', async () => {
    const r = await clock.tick(countingRelay());
    expect(r).toEqual({ switchedOff: true, expired: 0, released: 0, unchanged: 0, failed: 0 });
    expect(relayConnects).toBe(0);
    expect(await statusOf()).toEqual({ due: 'pending_approval', run: 'pending_approval', future: 'pending_approval', approved: 'approved' });
    expect((await payoutsOf(P.due)).map((p: { b: string }) => p.b)).toEqual([B.due, B.due]);
    // F16-3: while the undecided batch holds its slot, the next batch of its type cannot be prepared
    await expect(approvals.prepare(T, checker, { batchType: types.due, executeAt: new Date(Date.now() + 3 * 60 * MIN) }))
      .rejects.toMatchObject({ code: 'PAYOUT_BATCH_ALREADY_PENDING' });
    expect(await auditOf()).toEqual([]);
    expect(await eventsOf()).toEqual([]);
  });

  it('the claim, run AS kv_relay (the clock\'s own statement): the overdue pending batches, never the not-yet-due one nor the approved one', async () => {
    const c = await relay.connect();
    try {
      await c.query('BEGIN READ ONLY');
      const due = await new PayoutBatchRepository(pools).findDueForExpiry({ query: (sql: string, params?: unknown[]) => c.query(sql, params as never) } as never, 100000);
      await c.query('ROLLBACK');
      const ids = new Set(due.map((d) => d.id));
      expect([ids.has(B.due), ids.has(B.run), ids.has(B.future), ids.has(B.approved)]).toEqual([true, true, false, false]);
      expect(due.find((d) => d.id === B.due)?.tenantId).toBe(T);
    } finally { c.release(); }
  });

  it('ON → the overdue undecided batches expire; their payouts are released, still queued and unpaid; not-yet-due and approved are untouched', async () => {
    await setFlag(true);
    const r = await clock.tick(countingRelay());
    expect(r.switchedOff).toBe(false);
    expect(r.failed).toBe(0);
    expect(r.expired).toBeGreaterThanOrEqual(2);   // this spec's two (another suite's overdue leftovers may expire too)
    expect(relayConnects).toBe(1);
    expect(await statusOf()).toEqual({ due: 'expired', run: 'expired', future: 'pending_approval', approved: 'approved' });
    // released exactly as a rejection releases: batch_id NULL, still queued, the amount unchanged, nothing paid
    for (const p of await payoutsOf([...P.due, ...P.run])) expect(p).toEqual({ s: 'queued', b: null, a: AMOUNT.toString(), l: null, g: null });
    expect(await payoutsOf(P.future)).toEqual([{ s: 'queued', b: B.future, a: AMOUNT.toString(), l: null, g: null }]);
    expect(await payoutsOf(P.approved)).toEqual([{ s: 'queued', b: B.approved, a: AMOUNT.toString(), l: null, g: null }]);
    // the expired batch was written by nobody: no decision columns
    const due = (await admin.query(`SELECT decided_by, decided_at, decision_note FROM payout_batches WHERE id = $1`, [B.due])).rows[0];
    expect(due).toEqual({ decided_by: null, decided_at: null, decision_note: null });
  });

  it('ONE audit row per expiry, by the system (actor NULL, role system); ONE notice event each, addressed to the maker', async () => {
    const audits = await auditOf();
    expect(audits.map((a: { id: string; actor_user_id: string | null; actor_role: string; new_value: { status: string; releasedClaims: number } }) =>
      [a.id, a.actor_user_id, a.actor_role, a.new_value.status, a.new_value.releasedClaims]))
      .toEqual([[B.due, null, 'system', 'expired', 2], [B.run, null, 'system', 'expired', 1]].sort((x, y) => (String(x[0]) < String(y[0]) ? -1 : 1)));
    const ev = await eventsOf();
    expect(ev.map((e: { id: string; t: string; a: string; payload: Record<string, unknown> }) => [e.id, e.t, e.a, e.payload.makerUserId, e.payload.payoutCount, e.payload.batchType]))
      .toEqual([[B.due, T, 'payout_batch', maker, 2, types.due], [B.run, T, 'payout_batch', maker, 1, types.run]].sort((x, y) => (String(x[0]) < String(y[0]) ? -1 : 1)));
    for (const e of ev) expect(String(e.payload.executeOn)).toMatch(/^\d{2}\/\d{2}\/\d{4}$/);
  });

  it('a re-run does nothing: no batch moves again, no second audit row or notice; the service on a not-yet-due or approved batch answers null', async () => {
    await clock.tick(countingRelay());
    expect(await statusOf()).toEqual({ due: 'expired', run: 'expired', future: 'pending_approval', approved: 'approved' });
    expect((await auditOf()).length).toBe(2);
    expect((await eventsOf()).length).toBe(2);
    for (const id of [B.due, B.future, B.approved]) expect([id, await expiry.expire(T, id)]).toEqual([id, null]);
    expect(await payoutsOf(P.approved)).toEqual([{ s: 'queued', b: B.approved, a: AMOUNT.toString(), l: null, g: null }]);
  });

  it('the next prepare of the expired type is no longer blocked (uq_payout_batch_pending) and carries the released payouts — two people again', async () => {
    const prep = await approvals.prepare(T, checker, { batchType: types.due, executeAt: new Date(Date.now() + 3 * 60 * MIN) });
    expect(prep.claimed).toBeGreaterThanOrEqual(3);   // the three released payouts (due ×2, run ×1) ride the new batch
    const rows = await payoutsOf([...P.due, ...P.run]);
    for (const p of rows) expect(p).toMatchObject({ s: 'queued', b: prep.batchId });
    expect((await admin.query(`SELECT status, decided_by FROM payout_batches WHERE id = $1`, [prep.batchId])).rows[0]).toEqual({ status: 'pending_approval', decided_by: null });
    // its maker may not decide it (the two-person rule binds the new batch as every batch)
    await expect(approvals.decide(T, checker, prep.batchId, { decision: 'approved' })).rejects.toMatchObject({ code: 'PAYOUT_BATCH_SAME_PERSON' });
  });

  it('the notice is servable: push + in-app × en / hi / gu with approved serving versions; its two variables are declared', async () => {
    const rows = (await admin.query(
      `SELECT t.channel || '/' || t.language_code AS k FROM notification_templates t
         JOIN notification_template_versions v ON v.id = t.serving_version_id AND v.lifecycle = 'approved'
        WHERE t.event_code = 'payout.batch_expired' AND t.tenant_id IS NULL AND t.is_active AND t.deleted_at IS NULL ORDER BY 1`)).rows.map((r: { k: string }) => r.k);
    expect(rows).toEqual(['inapp/en', 'inapp/gu', 'inapp/hi', 'push/en', 'push/gu', 'push/hi']);
    const vars = (await admin.query(`SELECT name FROM notification_event_variables WHERE event_code = 'payout.batch_expired' ORDER BY 1`)).rows.map((r: { name: string }) => r.name);
    expect(vars).toEqual(['executeOn', 'payoutCount']);
    expect((await admin.query(`SELECT priority, default_channels FROM notification_events WHERE code = 'payout.batch_expired'`)).rows[0])
      .toEqual({ priority: 'important', default_channels: ['push', 'inapp'] });
  });
});
