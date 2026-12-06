// src/__tests__/follow25-three-truths.integration.spec.ts · PC-56 FOLLOW-25 — NO EMPTY NOTICE, NO WAITING CLOSE (integration).
//
// Over the database the harness builds from the real chain (migrations 0001–0280 + seeds). `payout_batch_stall_release` as seeded (OFF),
// switched on ONLY inside this spec and restored after; `payout_batch_expiry` is never switched (the expiry SERVICE is driven directly).
// The stall-release clock ticks on a pool that LOGS IN AS kv_relay (the runner's role); each release runs as kv_app under RLS; the close is
// the real PayoutBatchService.closeFinished — the same object the payout-execution tick holds.
//   C-3 (F18-3): a stall-released batch with nothing unsettled left is `executed` at the end of the SAME tick, with exactly what settled;
//        a released batch that still holds an unsettled payout is not closed; the execution tick's own close then (and another tick) changes
//        nothing — one transition, one `payout_batch_executed` event, executed_at kept;
//   C-2 (F17b-3): a stalled batch with nothing never-sent releases nothing and writes no items-released notice; an undecided batch that
//        expires holding 0 payouts writes ONE expiry notice, payoutCount 0, and the SERVED words (each approved serving version) read it
//        truthfully in en / hi / gu.
// C-1 (F13-4) is proven live by follow14-dark-jobs-speak.integration.spec.ts (STOPPED here: already covered — build_follow25_notes.md §0).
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
import { PayoutBatchExpiryService } from '../modules/payments/services/payout-batch-expiry.service';
import { PayoutBatchService } from '../modules/payments/services/payout-batch.service';
import { PaymentsPublisher } from '../modules/payments/events/payments.publisher';
import { NotificationTemplate } from '../modules/communication/domain/notification-template.entity';

const APP_URL = process.env.DATABASE_URL;
const ADMIN_URL = process.env.DATABASE_ADMIN_URL;
const run = APP_URL && ADMIN_URL ? describe : describe.skip;
/** A random value made at run time for a setting AppConfig requires, and for the scratch kv_relay login (nothing real is signed with it). */
const fresh = () => randomBytes(24).toString('hex');
const MIN = 60_000;

run('PC-56 FOLLOW-25 · no empty notice, no waiting close (integration, kv_relay login, kv_app under RLS)', () => {
  let admin: Pool; let relay: Pool; let pools: PgPoolProvider; let cache: InMemoryCacheService;
  let clock: PayoutBatchStallReleaseClock; let stall: PayoutBatchStallReleaseService; let expiry: PayoutBatchExpiryService; let close: PayoutBatchService;
  let flagBefore: { is_enabled: boolean; rollout_pct: number; rules: unknown } | undefined;
  const T = randomUUID(); const maker = randomUUID(); const checker = randomUUID(); const seller = randomUUID();
  const bankOk = randomUUID(); const bankStuck = randomUUID();
  let purpose = '';
  /** DONE: approved, 80 h past — one paid, one stuck never-sent (released → nothing unsettled left → closes in the tick).
   *  WAIT: approved, 80 h past — one stuck never-sent (released) and one with a counted attempt (stays queued → not closed).
   *  NONE: approved, 80 h past — only a payout with a counted attempt (nothing never-sent: nothing released, no notice).
   *  EMPTY: pending_approval, cut-off passed, holding no payout (expires with 0). */
  const B = { done: randomUUID(), wait: randomUUID(), none: randomUUID(), empty: randomUUID() };
  const types = Object.fromEntries(Object.keys(B).map((k) => [k, `f25_${k}_${T.slice(0, 6)}`])) as Record<keyof typeof B, string>;
  const P = { paid: '', stuck1: '', stuck2: '', att2: '', att3: '' };
  const AMOUNT = 34567n;
  let grouped = -1;

  const setFlag = async (on: boolean) => {
    await admin.query(`UPDATE feature_flags SET is_enabled = $2, rollout_pct = 100, rules = '{}'::jsonb WHERE key = $1`, [PAYOUT_BATCH_STALL_RELEASE_FLAG, on]);
    for (const k of [`flag:${PAYOUT_BATCH_STALL_RELEASE_FLAG}`, `flagstale:${PAYOUT_BATCH_STALL_RELEASE_FLAG}`]) await cache.del(k);
  };
  const batchOf = async (id: string) => (await admin.query(
    `SELECT status, total_minor::text AS total, count, executed_at FROM payout_batches WHERE id = $1`, [id])).rows[0];
  const payoutOf = async (id: string) => (await admin.query(`SELECT status::text AS s, batch_id::text AS b FROM payouts WHERE id = $1`, [id])).rows[0];
  const eventsOf = async (type: string, aggregate: string) => (await admin.query(
    `SELECT payload FROM outbox_events WHERE event_type = $1 AND aggregate_id = $2 AND tenant_id IS NOT DISTINCT FROM $3`, [type, aggregate, T])).rows;
  const executedEvents = async (id: string) => (await admin.query(
    `SELECT count(*)::int AS n FROM outbox_events WHERE event_type = 'payments.payout_batch_executed' AND aggregate_id = $1`, [id])).rows[0].n;
  const auditCount = async (id: string) => (await admin.query(`SELECT count(*)::int AS n FROM audit_log WHERE entity_id = $1`, [id])).rows[0].n;

  const newPayout = async (batch: string, bank: string): Promise<string> => {
    const id = randomUUID();
    await admin.query(
      `INSERT INTO payouts (id, tenant_id, user_id, bank_account_id, purpose_id, amount_minor, currency_code, status, provider_code, idempotency_key, batch_id)
       VALUES ($1,$2,$3,$4,$5,$6,'INR','queued','razorpayx',$7,$8)`,
      [id, T, seller, bank, purpose, AMOUNT.toString(), `f25:${id}`, batch]);
    return id;
  };

  beforeAll(async () => {
    admin = new Pool({ connectionString: ADMIN_URL });
    flagBefore = (await admin.query(`SELECT is_enabled, rollout_pct, rules FROM feature_flags WHERE key = $1`, [PAYOUT_BATCH_STALL_RELEASE_FLAG])).rows[0];
    const relayPassword = fresh();   // hex only: safe inside the literal below
    await admin.query(`ALTER ROLE kv_relay WITH LOGIN PASSWORD '${relayPassword}'`);
    const u = new URL(APP_URL as string); u.username = 'kv_relay'; u.password = relayPassword;
    relay = new Pool({ connectionString: u.toString(), max: 2, application_name: 'follow25-relay' });

    const cfg = new AppConfig({ NODE_ENV: 'test', DATABASE_URL: APP_URL, JWT_ACCESS_SECRET: fresh(), AUTH_HASH_PEPPER: fresh(), SHARD_COUNT: '1' });
    pools = new PgPoolProvider(cfg);
    const uow = new PgUnitOfWork(pools, new ShardRouter(cfg));
    const repo = new PayoutBatchRepository(pools);
    cache = new InMemoryCacheService();
    const flags = new FlagsService(pools, cache);
    stall = new PayoutBatchStallReleaseService(uow, repo, new AuditWriter(pools), new PgOutboxWriter());
    expiry = new PayoutBatchExpiryService(uow, repo, new AuditWriter(pools), new PgOutboxWriter());
    close = new PayoutBatchService(new PromMetrics(), repo, new PaymentsPublisher(new PgOutboxWriter()));
    clock = new PayoutBatchStallReleaseClock(cadenceOf('payout-batch-stall-release'), repo, stall, flags, close);

    await makeTenant(admin, T, 'F25');
    for (const x of [maker, checker, seller]) await makeUser(admin, x);
    for (const [b, l4] of [[bankOk, '2525'], [bankStuck, '2526']]) {
      await admin.query(`INSERT INTO bank_accounts (id, user_id, tenant_id, account_kind, account_last4, ifsc, holder_name, vault_ref) VALUES ($1,$2,$3,'bank',$4,'TEST0000280','Payee',$5)`,
        [b, seller, T, l4, `fa_${b.slice(0, 8)}`]);
    }
    await markBankVerified(admin, bankOk, T);
    purpose = String((await admin.query(`SELECT id FROM lookup_values WHERE type_code='payout_purpose' AND tenant_id IS NULL AND code='settlement'`)).rows[0].id);

    for (const k of ['done', 'wait', 'none'] as const) {
      await arrangePendingBatch(admin, { id: B[k], tenant: T, maker, executeAt: new Date(Date.now() + 60 * MIN), batchType: types[k] });
    }
    P.paid = await newPayout(B.done, bankOk); P.stuck1 = await newPayout(B.done, bankStuck);
    P.stuck2 = await newPayout(B.wait, bankStuck); P.att2 = await newPayout(B.wait, bankStuck);
    P.att3 = await newPayout(B.none, bankStuck);
    for (const k of ['done', 'wait', 'none'] as const) { await decideBatch(admin, B[k], 'approved', checker); await testClockAgeBatch(admin, B[k], 80); }
    await admin.query(`UPDATE payouts SET status='processing' WHERE id=$1`, [P.paid]);
    await admin.query(`UPDATE payouts SET status='success', gateway_payout_id='pout_f25_paid' WHERE id=$1`, [P.paid]);
    for (const id of [P.att2, P.att3]) await admin.query(`UPDATE payouts SET auto_attempts=1 WHERE id=$1`, [id]);
    // an undecided batch whose cut-off has passed, holding NO payout
    await arrangePendingBatch(admin, { id: B.empty, tenant: T, maker, cutOffAt: new Date(Date.now() - 5 * MIN), executeAt: new Date(Date.now() + 30 * MIN), batchType: types.empty });
    grouped = (await batchOf(B.done)).count;
  }, 60000);

  afterAll(async () => {
    if (flagBefore) await admin?.query(`UPDATE feature_flags SET is_enabled = $2, rollout_pct = $3, rules = $4::jsonb WHERE key = $1`,
      [PAYOUT_BATCH_STALL_RELEASE_FLAG, flagBefore.is_enabled, flagBefore.rollout_pct, JSON.stringify(flagBefore.rules)]).catch(() => undefined);
    for (const k of [`flag:${PAYOUT_BATCH_STALL_RELEASE_FLAG}`, `flagstale:${PAYOUT_BATCH_STALL_RELEASE_FLAG}`]) await cache?.del(k);
    await admin?.query(`UPDATE outbox_events SET status='published', published_at=now() WHERE status='pending' AND tenant_id = $1`, [T]).catch(() => undefined);
    await admin?.query(`UPDATE payouts SET status='cancelled' WHERE tenant_id = $1 AND status='queued' AND batch_id IS NULL`, [T]).catch(() => undefined);
    await relay?.end(); await pools?.onModuleDestroy(); await admin?.end();
  });

  it('the flag is seeded OFF; the clock\'s pool logs in as kv_relay', async () => {
    expect(flagBefore).toEqual({ is_enabled: false, rollout_pct: 100, rules: {} });
    expect((await relay.query(`SELECT current_user AS u`)).rows[0].u).toBe('kv_relay');
  });

  it('C-3 · ONE tick: the released batch with nothing unsettled left is executed (Σ success, the grouped count); the one with an unsettled payout is not', async () => {
    await setFlag(true);
    const r = await clock.tick(relay);
    expect(r.failures).toEqual([]);
    expect(r.closed).toBeGreaterThanOrEqual(1);
    expect(await payoutOf(P.stuck1)).toEqual({ s: 'queued', b: null });
    expect(await payoutOf(P.stuck2)).toEqual({ s: 'queued', b: null });
    expect(await batchOf(B.done)).toMatchObject({ status: 'executed', total: AMOUNT.toString(), count: grouped });
    expect((await batchOf(B.done)).executed_at).not.toBeNull();
    expect(await executedEvents(B.done)).toBe(1);
    // WAIT still holds a queued payout with a counted attempt: the close's verdict leaves it
    expect(await payoutOf(P.att2)).toEqual({ s: 'queued', b: B.wait });
    expect((await batchOf(B.wait)).status).toBe('approved');
    expect(await executedEvents(B.wait)).toBe(0);
  });

  it('C-3 · idempotent with the execution tick\'s own close, and with the next stall tick: no second transition, event or audit row', async () => {
    const before = await batchOf(B.done);
    const audits = await auditCount(B.done);
    const c = await close.closeFinished(relay, 500);   // what the payout-execution tick runs after its claim
    expect(c.left.error ?? 0).toBe(0);
    await clock.tick(relay);
    expect(await batchOf(B.done)).toEqual(before);
    expect(await executedEvents(B.done)).toBe(1);
    expect(await auditCount(B.done)).toBe(audits);
    expect((await batchOf(B.wait)).status).toBe('approved');
    expect(await executedEvents(B.wait)).toBe(0);
  });

  it('C-2 · a stalled batch with nothing never-sent: nothing released, NO items-released notice; only the released batches have one, each counting ≥ 1', async () => {
    expect(await stall.release(T, B.none)).toBeNull();
    expect(await payoutOf(P.att3)).toEqual({ s: 'queued', b: B.none });
    expect(await eventsOf('payments.payout_batch_items_released', B.none)).toEqual([]);
    expect((await eventsOf('payments.payout_batch_items_released', B.done)).map((e: { payload: { payoutCount: number } }) => e.payload.payoutCount)).toEqual([1]);
    expect((await eventsOf('payments.payout_batch_items_released', B.wait)).map((e: { payload: { payoutCount: number } }) => e.payload.payoutCount)).toEqual([1]);
    const zero = (await admin.query(
      `SELECT count(*)::int AS n FROM outbox_events WHERE event_type = 'payments.payout_batch_items_released' AND (payload->>'payoutCount')::int < 1`)).rows[0].n;
    expect(zero).toBe(0);
  });

  it('C-2 · an undecided batch that expires holding 0 payouts: ONE expiry notice, payoutCount 0, and the SERVED words read it truthfully', async () => {
    expect(await expiry.expire(T, B.empty)).toEqual({ batchId: B.empty, releasedClaims: 0 });
    expect((await batchOf(B.empty)).status).toBe('expired');
    const ev = await eventsOf('payments.payout_batch_expired', B.empty);
    expect(ev).toHaveLength(1);
    expect(ev[0].payload).toMatchObject({ makerUserId: maker, payoutCount: 0 });
    const served = (await admin.query(
      `SELECT t.channel, t.language_code, v.subject, v.body, v.version_no FROM notification_templates t
         JOIN notification_template_versions v ON v.id = t.serving_version_id AND v.lifecycle = 'approved'
        WHERE t.event_code = 'payout.batch_expired' AND t.tenant_id IS NULL AND t.is_active AND t.deleted_at IS NULL ORDER BY 1, 2`)).rows;
    expect(served.map((s: { channel: string; language_code: string }) => `${s.channel}/${s.language_code}`)).toEqual(['inapp/en', 'inapp/gu', 'inapp/hi', 'push/en', 'push/gu', 'push/hi']);
    for (const s of served) {
      const { body } = NotificationTemplate.rehydrate({ id: 'x', eventCode: 'payout.batch_expired', channel: s.channel, languageCode: s.language_code,
        tenantId: null, subject: s.subject, body: s.body, providerTemplateRef: null, isActive: true }).render(ev[0].payload);
      expect([s.channel, s.language_code, body.includes(': 0')]).toEqual([s.channel, s.language_code, true]);
      expect(body).not.toMatch(/(Its|इसके|તેની) 0 /);
      expect(body).toContain(String(ev[0].payload.executeOn));
    }
    expect(await expiry.expire(T, B.empty)).toBeNull();   // once
    expect(await eventsOf('payments.payout_batch_expired', B.empty)).toHaveLength(1);
  });
});
