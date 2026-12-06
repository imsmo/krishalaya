// src/__tests__/follow18-stall-release.integration.spec.ts · PC-56 FOLLOW-18 D-1 — AN APPROVED BATCH ALWAYS FINISHES.
//
// Over the database the harness builds from the real chain (migrations 0001–0275 + seeds), `payout_batch_stall_release` as seeded (OFF),
// switched on ONLY inside this spec and restored after. The clock ticks on a pool that LOGS IN AS kv_relay (the runner's role); each release
// runs as kv_app under RLS (the real PayoutBatchStallReleaseService over the real unit of work), against the real 0268 / 0274 / 0275 trigger;
// the close is the real PayoutBatchService.closeFinished on the kv_relay pool (what the payout-execution tick runs after each claim):
//   OFF → no connection, no query, nothing released; the stalled batch blocks the next prepare of its type;
//   ON  → a NEVER-SENT payout stuck (₹1 check failed) in an approved batch 80 h past execute_at leaves it, STILL queued and unpaid; the
//         batch then closes `executed` with exactly what settled; one audit row per payout (system); one notice event to the maker;
//   a payout with a provider reference, or with a counted attempt, in an EXECUTING batch past the grace is never released (and the
//   trigger refuses it even when asked directly); a batch 10 h past execute_at is untouched;
//   a re-run does nothing; the next prepare of the closed batch's type succeeds; the notice is servable.
import { randomBytes, randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { makeTenant, makeUser } from '../../test/helpers/fixtures';
import { markBankVerified } from '../../test/helpers/bank-verified';
import { arrangePendingBatch, decideBatch, testClockAgeBatch } from '../../test/helpers/payout-batch';
import { AppConfig } from '../core/config/app-config';
import { PgPoolProvider } from '../core/database/pg-pool.provider';
import { ShardRouter } from '../core/sharding/shard-router';
import { PgUnitOfWork } from '../core/database/unit-of-work.pg';
import { PgOutboxWriter } from '../core/outbox/outbox.writer.pg';
import { AuditWriter } from '../core/audit/audit.writer';
import { InMemoryCacheService } from '../core/cache/cache.service.in-memory';
import { FlagsService } from '../core/feature-flags/flags.service';
import { PromMetrics } from '../core/observability/metrics.prom';
import { cadenceOf } from '../core/jobs/clock-cadence';
import { PayoutBatchRepository } from '../modules/payments/repositories/payout-batch.repository';
import { PayoutBatchStallReleaseService } from '../modules/payments/services/payout-batch-stall-release.service';
import { PayoutBatchStallReleaseClock, PAYOUT_BATCH_STALL_RELEASE_FLAG } from '../modules/payments/jobs/payout-batch-stall-release.job';
import { PayoutBatchService } from '../modules/payments/services/payout-batch.service';
import { PaymentsPublisher } from '../modules/payments/events/payments.publisher';
import { PayoutApprovalService } from '../modules/payments/services/payout-approval.service';
import { OrgWalletReadModel } from '../modules/payments/read-models/org-wallet.read-model';

const APP_URL = process.env.DATABASE_URL;
const ADMIN_URL = process.env.DATABASE_ADMIN_URL;
const run = APP_URL && ADMIN_URL ? describe : describe.skip;
/** A random value made at run time for a setting AppConfig requires, and for the scratch kv_relay login (nothing real is signed with it). */
const fresh = () => randomBytes(24).toString('hex');
const MIN = 60_000;

run('PC-56 FOLLOW-18 · a never-sent payout leaves a stalled approved batch, unpaid; the batch finishes (integration, kv_relay login, kv_app under RLS)', () => {
  let admin: Pool; let relay: Pool; let pools: PgPoolProvider; let cache: InMemoryCacheService; let flags: FlagsService;
  let clock: PayoutBatchStallReleaseClock; let svc: PayoutBatchStallReleaseService; let approvals: PayoutApprovalService; let close: PayoutBatchService;
  let flagBefore: { is_enabled: boolean; rollout_pct: number; rules: unknown } | undefined;
  const T = randomUUID(); const maker = randomUUID(); const checker = randomUUID(); const seller = randomUUID();
  const bankOk = randomUUID(); const bankStuck = randomUUID();   // ₹1-verified; never verified (the claim skips it for ever)
  let purpose = '';
  /** S1: approved, 80 h past — one paid, one stuck never-sent. S2: EXECUTING, 80 h past — a provider ref, an attempt, one never-sent.
   *  F: approved, 10 h past (inside the grace) — one stuck never-sent. */
  const B = { s1: randomUUID(), s2: randomUUID(), f: randomUUID() };
  const types = { s1: `f18_s1_${T.slice(0, 6)}`, s2: `f18_s2_${T.slice(0, 6)}`, f: `f18_f_${T.slice(0, 6)}` };
  const P = { paid: '', stuck1: '', ref: '', att: '', stuck2: '', early: '' };
  const AMOUNT = 23456n;
  let s1Grouped = -1;

  let relayConnects = 0;
  const countingRelay = () => ({ connect: async () => { relayConnects += 1; return relay.connect(); } }) as unknown as Pool;
  const setFlag = async (on: boolean) => {
    await admin.query(`UPDATE feature_flags SET is_enabled = $2, rollout_pct = 100, rules = '{}'::jsonb WHERE key = $1`, [PAYOUT_BATCH_STALL_RELEASE_FLAG, on]);
    for (const k of [`flag:${PAYOUT_BATCH_STALL_RELEASE_FLAG}`, `flagstale:${PAYOUT_BATCH_STALL_RELEASE_FLAG}`]) await cache.del(k);
  };
  const batchOf = async (id: string) => (await admin.query(`SELECT status, total_minor::text AS total, count FROM payout_batches WHERE id = $1`, [id])).rows[0];
  const payoutOf = async (id: string) => (await admin.query(
    `SELECT status::text AS s, batch_id::text AS b, amount_minor::text AS a, gateway_payout_id AS g, auto_attempts AS n FROM payouts WHERE id = $1`, [id])).rows[0];
  const auditOf = async () => (await admin.query(
    `SELECT entity_id::text AS id, actor_user_id, actor_role, old_value, new_value FROM audit_log WHERE action = 'payout.batch_item_released' AND tenant_id = $1 ORDER BY entity_id`, [T])).rows;
  const eventsOf = async () => (await admin.query(
    `SELECT aggregate_id::text AS id, payload FROM outbox_events WHERE event_type = 'payments.payout_batch_items_released' AND tenant_id = $1 ORDER BY aggregate_id`, [T])).rows;
  const as = async (role: string | null, sql: string, params: unknown[], tenant?: string) => {
    const c = await admin.connect();
    try {
      await c.query('BEGIN');
      if (role) await c.query(`SET LOCAL ROLE ${role}`);
      if (tenant) await c.query(`SELECT set_config('app.tenant_id', $1, true)`, [tenant]);
      const r = await c.query(sql, params as never[]);
      await c.query('ROLLBACK');
      return { code: null as string | null, message: null as string | null, rows: r.rows };
    } catch (e: any) {
      await c.query('ROLLBACK').catch(() => undefined);
      return { code: e.code ?? null, message: e.message ?? null, rows: [] };
    } finally { c.release(); }
  };

  const newPayout = async (batch: string, bank: string): Promise<string> => {
    const id = randomUUID();
    await admin.query(
      `INSERT INTO payouts (id, tenant_id, user_id, bank_account_id, purpose_id, amount_minor, currency_code, status, provider_code, idempotency_key, batch_id)
       VALUES ($1,$2,$3,$4,$5,$6,'INR','queued','razorpayx',$7,$8)`,
      [id, T, seller, bank, purpose, AMOUNT.toString(), `f18:${id}`, batch]);
    return id;
  };
  const draftBatch = async (id: string, type: string) => {
    await arrangePendingBatch(admin, { id, tenant: T, maker, executeAt: new Date(Date.now() + 60 * MIN), batchType: type });
  };

  beforeAll(async () => {
    admin = new Pool({ connectionString: ADMIN_URL });
    flagBefore = (await admin.query(`SELECT is_enabled, rollout_pct, rules FROM feature_flags WHERE key = $1`, [PAYOUT_BATCH_STALL_RELEASE_FLAG])).rows[0];
    const relayPassword = fresh();   // hex only: safe inside the literal below
    await admin.query(`ALTER ROLE kv_relay WITH LOGIN PASSWORD '${relayPassword}'`);
    const u = new URL(APP_URL as string); u.username = 'kv_relay'; u.password = relayPassword;
    relay = new Pool({ connectionString: u.toString(), max: 2, application_name: 'follow18-relay' });

    const cfg = new AppConfig({ NODE_ENV: 'test', DATABASE_URL: APP_URL, JWT_ACCESS_SECRET: fresh(), AUTH_HASH_PEPPER: fresh(), SHARD_COUNT: '1' });
    pools = new PgPoolProvider(cfg);
    const uow = new PgUnitOfWork(pools, new ShardRouter(cfg));
    const repo = new PayoutBatchRepository(pools);
    cache = new InMemoryCacheService();
    flags = new FlagsService(pools, cache);
    svc = new PayoutBatchStallReleaseService(uow, repo, new AuditWriter(pools), new PgOutboxWriter());
    approvals = new PayoutApprovalService(uow, repo, new OrgWalletReadModel(pools));
    close = new PayoutBatchService(new PromMetrics(), repo, new PaymentsPublisher(new PgOutboxWriter()));
    clock = new PayoutBatchStallReleaseClock(cadenceOf('payout-batch-stall-release'), repo, svc, flags, close);   // FOLLOW-25 C-3: + the close

    await makeTenant(admin, T, 'F18');
    for (const x of [maker, checker, seller]) await makeUser(admin, x);
    for (const [b, l4] of [[bankOk, '1818'], [bankStuck, '1819']]) {
      await admin.query(`INSERT INTO bank_accounts (id, user_id, tenant_id, account_kind, account_last4, ifsc, holder_name, vault_ref) VALUES ($1,$2,$3,'bank',$4,'TEST0000275','Payee',$5)`,
        [b, seller, T, l4, `fa_${b.slice(0, 8)}`]);
    }
    await markBankVerified(admin, bankOk, T);
    purpose = String((await admin.query(`SELECT id FROM lookup_values WHERE type_code='payout_purpose' AND tenant_id IS NULL AND code='settlement'`)).rows[0].id);

    // payouts are born into the DRAFT batch (0268), then a second person signs it; then the test clock stands in for the days passing
    await draftBatch(B.s1, types.s1);
    P.paid = await newPayout(B.s1, bankOk); P.stuck1 = await newPayout(B.s1, bankStuck);
    await draftBatch(B.s2, types.s2);
    P.ref = await newPayout(B.s2, bankStuck); P.att = await newPayout(B.s2, bankStuck); P.stuck2 = await newPayout(B.s2, bankStuck);
    await draftBatch(B.f, types.f);
    P.early = await newPayout(B.f, bankStuck);
    for (const b of Object.values(B)) await decideBatch(admin, b, 'approved', checker);
    await testClockAgeBatch(admin, B.s1, 80); await testClockAgeBatch(admin, B.s2, 80); await testClockAgeBatch(admin, B.f, 10);
    // what the executor did in S1: the payable payout went out and succeeded (the machine's own edges, as the owner — no provider here)
    await admin.query(`UPDATE payouts SET status='processing' WHERE id=$1`, [P.paid]);
    await admin.query(`UPDATE payouts SET status='success', gateway_payout_id='pout_f18_paid' WHERE id=$1`, [P.paid]);
    // S2 is mid-close (executing) and holds two payouts that are NOT never-sent: a provider reference, and a counted attempt
    await admin.query(`UPDATE payout_batches SET status='executing' WHERE id=$1`, [B.s2]);
    await admin.query(`UPDATE payouts SET gateway_payout_id='pout_f18_ref' WHERE id=$1`, [P.ref]);
    await admin.query(`UPDATE payouts SET auto_attempts=1 WHERE id=$1`, [P.att]);
    await setFlag(false);   // as seeded
  }, 60000);

  afterAll(async () => {
    if (flagBefore) await admin?.query(`UPDATE feature_flags SET is_enabled = $2, rollout_pct = $3, rules = $4::jsonb WHERE key = $1`,
      [PAYOUT_BATCH_STALL_RELEASE_FLAG, flagBefore.is_enabled, flagBefore.rollout_pct, JSON.stringify(flagBefore.rules)]).catch(() => undefined);
    await admin?.query(`UPDATE outbox_events SET status='published', published_at=now() WHERE status='pending' AND tenant_id = $1`, [T]).catch(() => undefined);
    // nothing of this suite may stay claimable by another suite's claim (an unbatched queued payout is cancelled; a batched one cannot be)
    await admin?.query(`UPDATE payouts SET status='cancelled' WHERE tenant_id = $1 AND status='queued' AND batch_id IS NULL`, [T]).catch(() => undefined);
    await relay?.end(); await pools?.onModuleDestroy(); await admin?.end();
  });

  it('the flag is seeded OFF, and the clock\'s pool logs in as kv_relay', async () => {
    expect(flagBefore).toEqual({ is_enabled: false, rollout_pct: 100, rules: {} });
    expect((await relay.query(`SELECT current_user AS u`)).rows[0].u).toBe('kv_relay');
  });

  it('OFF → no connection, no query, nothing released; the stalled batch cannot close and blocks the next prepare of its type', async () => {
    const r = await clock.tick(countingRelay());
    expect(r).toEqual({ switchedOff: true, batches: 0, released: 0, unchanged: 0, failed: 0, closed: 0, failures: [] });
    expect(relayConnects).toBe(0);
    expect(await payoutOf(P.stuck1)).toMatchObject({ s: 'queued', b: B.s1 });
    await close.closeFinished(relay);
    expect((await batchOf(B.s1)).status).toBe('approved');   // items_in_flight: the stuck payout
    await expect(approvals.prepare(T, checker, { batchType: types.s1, executeAt: new Date(Date.now() + 3 * 60 * MIN) }))
      .rejects.toMatchObject({ code: 'PAYOUT_BATCH_ALREADY_PENDING' });
    expect(await auditOf()).toEqual([]);
    expect(await eventsOf()).toEqual([]);
  });

  it('the claim, run AS kv_relay (the clock\'s own statement): the stalled batches holding a never-sent payout — never the one inside the grace', async () => {
    const c = await relay.connect();
    try {
      await c.query('BEGIN READ ONLY');
      const found = await new PayoutBatchRepository(pools).findStalledForRelease({ query: (sql: string, params?: unknown[]) => c.query(sql, params as never) } as never, 100000);
      await c.query('ROLLBACK');
      const ids = new Set(found.map((d) => d.id));
      expect([ids.has(B.s1), ids.has(B.s2), ids.has(B.f)]).toEqual([true, true, false]);
      expect(found.find((d) => d.id === B.s1)?.tenantId).toBe(T);
    } finally { c.release(); }
  });

  it('THE TRIGGER, asked directly (kv_app and the owner): a payout with a provider reference or a counted attempt never leaves a signed batch; inside the grace nothing leaves', async () => {
    const RELEASE = `UPDATE payouts SET batch_id=NULL, updated_at=now() WHERE id=$1 RETURNING id`;
    for (const id of [P.ref, P.att, P.early]) for (const role of ['kv_app', null]) {
      const r = await as(role, RELEASE, [id], role ? T : undefined);
      expect([id, role, r.code, r.message]).toEqual([id, role, '23514', expect.stringContaining('PAYOUT_IMMUTABLE_FIELD (0260, 0268)')]);
    }
    expect((await as('kv_app', RELEASE, [P.stuck2], T)).rows.length).toBe(1);   // the never-sent one past the grace: admitted (rolled back)
  });

  it('ON → only the never-sent payouts past the grace leave, STILL queued and unpaid; the rest stay where they are', async () => {
    await setFlag(true);
    s1Grouped = (await batchOf(B.s1)).count;   // FOLLOW-25: the grouped count before the tick (the close keeps it)
    const r = await clock.tick(countingRelay());
    expect(r.switchedOff).toBe(false);
    expect(r.failures).toEqual([]);
    expect(r.failed).toBe(0);
    expect(r.batches).toBeGreaterThanOrEqual(2);   // this spec's two (another suite's stalled leftovers may be released too)
    // one kv_relay claim; then (PC-56 FOLLOW-25 C-3) the existing close's own transaction for each batch released from — no candidate query
    expect(relayConnects).toBe(1 + r.batches);
    for (const id of [P.stuck1, P.stuck2]) expect(await payoutOf(id)).toEqual({ s: 'queued', b: null, a: AMOUNT.toString(), g: null, n: 0 });
    expect(await payoutOf(P.ref)).toMatchObject({ s: 'queued', b: B.s2, g: 'pout_f18_ref' });
    expect(await payoutOf(P.att)).toMatchObject({ s: 'queued', b: B.s2, n: 1 });
    expect(await payoutOf(P.early)).toMatchObject({ s: 'queued', b: B.f });
    expect(await payoutOf(P.paid)).toMatchObject({ s: 'success', b: B.s1 });
    // PC-56 FOLLOW-25 C-3: the release writes no batch status; the EXISTING close, run by the same tick after the releases committed,
    // finishes S1 (nothing unsettled is left) and leaves S2 (a payout maybe at the provider) and F (not released from)
    expect([(await batchOf(B.s1)).status, (await batchOf(B.s2)).status, (await batchOf(B.f)).status]).toEqual(['executed', 'executing', 'approved']);
    expect(r.closed).toBeGreaterThanOrEqual(1);
  });

  it('S1 closed with exactly what settled (Σ success, the grouped count); the execution tick\'s own close then changes nothing; S2 does not close', async () => {
    const before = await batchOf(B.s1);
    expect(before).toEqual({ status: 'executed', total: AMOUNT.toString(), count: s1Grouped });
    await close.closeFinished(relay);
    expect(await batchOf(B.s1)).toEqual({ status: 'executed', total: AMOUNT.toString(), count: before.count });
    expect((await batchOf(B.s2)).status).toBe('executing');
    expect((await batchOf(B.f)).status).toBe('approved');
  });

  it('ONE audit row per released payout, by the system (actor NULL, role system); ONE notice event per batch, addressed to the maker, no amount', async () => {
    const audits = await auditOf();
    expect(audits.map((a: { id: string; actor_user_id: string | null; actor_role: string; old_value: { batchId: string }; new_value: { batchId: null } }) =>
      [a.id, a.actor_user_id, a.actor_role, a.old_value.batchId, a.new_value.batchId]))
      .toEqual([[P.stuck1, null, 'system', B.s1, null], [P.stuck2, null, 'system', B.s2, null]].sort((x, y) => (String(x[0]) < String(y[0]) ? -1 : 1)));
    const ev = await eventsOf();
    expect(ev.map((e: { id: string; payload: Record<string, unknown> }) => [e.id, e.payload.makerUserId, e.payload.payoutCount, e.payload.batchType]))
      .toEqual([[B.s1, maker, 1, types.s1], [B.s2, maker, 1, types.s2]].sort((x, y) => (String(x[0]) < String(y[0]) ? -1 : 1)));
    for (const e of ev) {
      expect(String(e.payload.executeOn)).toMatch(/^\d{2}\/\d{2}\/\d{4}$/);
      expect(Object.keys(e.payload).join(',')).not.toMatch(/amount|minor/i);
    }
  });

  it('a re-run does nothing: no second release, audit row or notice; the service on the batch inside the grace answers null', async () => {
    const r = await clock.tick(countingRelay());
    expect(r.failed).toBe(0);
    expect((await auditOf()).length).toBe(2);
    expect((await eventsOf()).length).toBe(2);
    for (const id of [B.s1, B.s2, B.f]) expect([id, await svc.release(T, id)]).toEqual([id, null]);
    expect(await payoutOf(P.early)).toMatchObject({ s: 'queued', b: B.f });
  });

  it('the next prepare of the closed batch\'s type succeeds and carries the released payouts — two people again', async () => {
    const prep = await approvals.prepare(T, checker, { batchType: types.s1, executeAt: new Date(Date.now() + 3 * 60 * MIN) });
    expect(prep.claimed).toBeGreaterThanOrEqual(2);
    for (const id of [P.stuck1, P.stuck2]) expect(await payoutOf(id)).toMatchObject({ s: 'queued', b: prep.batchId });
    expect((await admin.query(`SELECT status, decided_by FROM payout_batches WHERE id = $1`, [prep.batchId])).rows[0]).toEqual({ status: 'pending_approval', decided_by: null });
    await expect(approvals.decide(T, checker, prep.batchId, { decision: 'approved' })).rejects.toMatchObject({ code: 'PAYOUT_BATCH_SAME_PERSON' });
  });

  it('the notice is servable: push + in-app × en / hi / gu with approved serving versions; its two variables are declared', async () => {
    const rows = (await admin.query(
      `SELECT t.channel || '/' || t.language_code AS k FROM notification_templates t
         JOIN notification_template_versions v ON v.id = t.serving_version_id AND v.lifecycle = 'approved'
        WHERE t.event_code = 'payout.batch_items_released' AND t.tenant_id IS NULL AND t.is_active AND t.deleted_at IS NULL ORDER BY 1`)).rows.map((r: { k: string }) => r.k);
    expect(rows).toEqual(['inapp/en', 'inapp/gu', 'inapp/hi', 'push/en', 'push/gu', 'push/hi']);
    const vars = (await admin.query(`SELECT name FROM notification_event_variables WHERE event_code = 'payout.batch_items_released' ORDER BY 1`)).rows.map((r: { name: string }) => r.name);
    expect(vars).toEqual(['executeOn', 'payoutCount']);
    expect((await admin.query(`SELECT priority, default_channels FROM notification_events WHERE code = 'payout.batch_items_released'`)).rows[0])
      .toEqual({ priority: 'important', default_channels: ['push', 'inapp'] });
  });
});
