// modules/payments/__tests__/harden2-payout-gate.integration.spec.ts
// PC-56 HARDEN-2 (migration 0268) — THE PAYOUT GATE TRUSTS NO ONE, AGAIN. One test per REVIEW-2 probe (review2/LAW9_REVIEW_2.md),
// run live against the real schema, every refusal asserted by its SQLSTATE and its NAME:
//   R2-H1  a payout never returns to the queue (kv_relay re-queues a cancelled payout; kv_app re-queues a failed one into another
//          tenant's approved batch) — and the EXHAUSTIVE payout matrix, every (from, to) pair generated from payout.state.ts;
//   R2-H2  the two-person rule everywhere (a self-approval with the threshold nulled; execute_at pulled earlier; approved →
//          pending_approval; frozen columns; born-draft; attach only to a draft) — and the EXHAUSTIVE batch matrix from
//          payout-batch.state.ts; the real PayoutApprovalService refuses the maker by name (PAYOUT_BATCH_SAME_PERSON);
//   R2-M3  the TEMP-shadow probes on the two invoker trigger functions the review named, and the catalogue sweep;
//   R2-M4  penny_validation_id is never cleared (except by the erasure);
//   R2-M5  a payout to another person's account is refused (INSERT, and on the paying exit from queued);
//   R2-M6  a DSR is completed only by the executor; a tenant never rejects a member's request;
//   R2-M7  a desk seat is never re-pointed;
//   R2-L3 / 0252  kv_relay on subscriptions, kv_app on sms_spend_daily, the money-notice approver; the grant table;
//   and the whole payout flow at the DB, role by role: prepare → attach → two people → due → claim → success / failure + reversal /
//   requeue → batch close.
// Arranging runs as the OWNER; every probe of a role's power runs AS that role (SET LOCAL ROLE) in its own transaction.
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { makeTenant, makeUser } from '../../../../test/helpers/fixtures';
import { markBankVerified } from '../../../../test/helpers/bank-verified';
import { arrangePendingBatch, decideBatch, testClockAgeBatch, testClockMakeBatchDue } from '../../../../test/helpers/payout-batch';

import { AppConfig } from '../../../core/config/app-config';
import { PgPoolProvider } from '../../../core/database/pg-pool.provider';
import { ShardRouter } from '../../../core/sharding/shard-router';
import { PgUnitOfWork } from '../../../core/database/unit-of-work.pg';
import { PayoutBatchRepository } from '../repositories/payout-batch.repository';
import { PayoutApprovalService } from '../services/payout-approval.service';
import { OrgWalletReadModel } from '../read-models/org-wallet.read-model';
import { PAYOUT_STATUSES, PAYOUT_TRANSITIONS, type PayoutStatus } from '../domain/payout.state';
import { PAYOUT_BATCH_STATUSES, PAYOUT_BATCH_TRANSITIONS } from '../domain/payout-batch.state';

const APP_URL = process.env.DATABASE_URL;
const ADMIN_URL = process.env.DATABASE_ADMIN_URL;
const run = APP_URL ? describe : describe.skip;

type Outcome = { code: string | null; message: string | null; rows: any[] };

/** What one UPDATE may persist, derived from the domain table — never typed by hand:
 *  several of the machine's steps at once (the entity persists once), but never THROUGH queued, and INTO queued only by the
 *  machine's own direct edge (failed → queued). */
function payoutDbAdmits(from: PayoutStatus, to: PayoutStatus): boolean {
  if (to === 'queued') return PAYOUT_TRANSITIONS[from].includes('queued');
  const seen = new Set<PayoutStatus>();
  const stack: PayoutStatus[] = [...PAYOUT_TRANSITIONS[from]];
  while (stack.length) {
    const s = stack.pop() as PayoutStatus;
    if (seen.has(s)) continue;
    seen.add(s);
    if (s === 'queued') continue;            // never through the queue
    stack.push(...PAYOUT_TRANSITIONS[s]);
  }
  return seen.has(to);
}

/** The batch machine as the DB holds it: the domain table, plus the ONE edge real code writes that the file does not list
 *  (approved → executed, the close's single persist; pinned by follow13-0270.spec.ts). 'returned' is the admin plane's status (0114).
 *  PC-56 FOLLOW-13 (0270): 0268's two admin-realm edges, open → approved and open → returned, are REFUSED — their writers were deleted in
 *  FOLLOW-12 (F12-2). Stricter, never weaker: every pair this matrix admitted before is still judged, and two more now answer 23514. */
const BATCH_EXTRA_EDGES: ReadonlyArray<[string, string]> = [['approved', 'executed']];
const BATCH_STATUSES_DB = [...PAYOUT_BATCH_STATUSES, 'returned'] as const;
function batchDbAdmits(from: string, to: string): boolean {
  return ((PAYOUT_BATCH_TRANSITIONS as Record<string, readonly string[]>)[from] ?? []).includes(to)
    || BATCH_EXTRA_EDGES.some(([f, t]) => f === from && t === to);
}

run('PC-56 HARDEN-2 · 0268 · the payout gate trusts no one, again (integration, real Postgres)', () => {
  let admin: Pool;
  let pools: PgPoolProvider;
  let approvals: PayoutApprovalService;

  const tenantA = randomUUID(); const tenantB = randomUUID(); const tenantR = randomUUID();
  const seller = randomUUID(); const sellerB = randomUUID(); const sellerR = randomUUID();
  const maker = randomUUID(); const checker = randomUUID(); const makerR = randomUUID(); const checkerR = randomUUID();
  const bankV = randomUUID();       // seller's, tenant A, ₹1-verified
  const bankU = randomUUID();       // seller's, tenant A, never checked
  const bankB = randomUUID();       // sellerB's, tenant B, ₹1-verified
  const bankT = randomUUID();       // tenant A's own (organisation) account, ₹1-verified
  const bankR = randomUUID();       // sellerR's, tenant R, ₹1-verified (the real-service path)
  const AMOUNT = 50000n;
  let settlementPurpose = '';
  const mine: string[] = [];
  const HOUR = 3600_000;

  const as = async (role: string | null, sql: string, params: unknown[] = [], opts: { tenant?: string; user?: string; commit?: boolean; pre?: string[] } = {}): Promise<Outcome> => {
    const c = await admin.connect();
    try {
      await c.query('BEGIN');
      if (role) await c.query(`SET LOCAL ROLE ${role}`);
      if (opts.tenant) await c.query(`SELECT set_config('app.tenant_id', $1, true)`, [opts.tenant]);
      if (opts.user) await c.query(`SELECT set_config('app.user_id', $1, true)`, [opts.user]);
      for (const p of opts.pre ?? []) await c.query(p);
      const r = await c.query(sql, params as any[]);
      await c.query(opts.commit === false ? 'ROLLBACK' : 'COMMIT');
      return { code: null, message: null, rows: r.rows };
    } catch (e: any) {
      await c.query('ROLLBACK').catch(() => undefined);
      return { code: e.code ?? null, message: e.message ?? null, rows: [] };
    } finally { c.release(); }
  };
  const payout = async (id: string) => (await admin.query(`SELECT status::text s, batch_id FROM payouts WHERE id=$1`, [id])).rows[0];
  const batch = async (id: string) => (await admin.query(`SELECT status::text s, decided_by, execute_at, items_total_minor::text items FROM payout_batches WHERE id=$1`, [id])).rows[0];

  /** A queued payout, arranged as the owner. */
  const newPayout = async (o: { tenant?: string; user?: string | null; bank?: string; batch?: string | null } = {}): Promise<string> => {
    const id = randomUUID();
    await admin.query(
      `INSERT INTO payouts (id, tenant_id, user_id, bank_account_id, purpose_id, amount_minor, currency_code, status, provider_code, idempotency_key, batch_id)
       VALUES ($1,$2,$3,$4,$5,$6,'INR','queued','razorpayx',$7,$8)`,
      [id, o.tenant ?? tenantA, o.user === undefined ? seller : o.user, o.bank ?? bankV, settlementPurpose, AMOUNT.toString(), `h2:${id}`, o.batch ?? null]);
    mine.push(id);
    return id;
  };
  /** A payout arranged into `st` along the machine's own edges (owner, one legal UPDATE each). */
  const payoutIn = async (st: PayoutStatus): Promise<string> => {
    const id = await newPayout();
    const path: Record<PayoutStatus, PayoutStatus[]> = {
      queued: [], processing: ['processing'], success: ['processing', 'success'], failed: ['processing', 'failed'],
      reversed: ['processing', 'failed', 'reversed'], cancelled: ['cancelled'],
    };
    for (const s of path[st]) await admin.query(`UPDATE payouts SET status=$2 WHERE id=$1`, [id, s]);
    return id;
  };
  const pending = (tenant = tenantA, executeAt = new Date(Date.now() + 3 * HOUR), threshold: bigint | null = AMOUNT * 10n) =>
    arrangePendingBatch(admin, { tenant, maker, executeAt, thresholdMinor: threshold });
  const approvedBatch = async (tenant = tenantA, executeAt = new Date(Date.now() + 3 * HOUR)) => {
    const b = await pending(tenant, executeAt); await decideBatch(admin, b, 'approved', checker); return b;
  };

  beforeAll(async () => {
    admin = new Pool({ connectionString: ADMIN_URL ?? APP_URL });
    await makeTenant(admin, tenantA, 'H2A'); await makeTenant(admin, tenantB, 'H2B'); await makeTenant(admin, tenantR, 'H2R');
    for (const u of [seller, sellerB, sellerR, maker, checker, makerR, checkerR]) await makeUser(admin, u);
    const bank = (id: string, user: string | null, tenant: string | null, last4: string) => admin.query(
      `INSERT INTO bank_accounts (id, user_id, tenant_id, account_kind, account_last4, ifsc, holder_name, vault_ref) VALUES ($1,$2,$3,'bank',$4,'TEST0000268','Payee',$5)`,
      [id, user, tenant, last4, `fa_${id.slice(0, 8)}`]);
    await bank(bankV, seller, tenantA, '2681'); await markBankVerified(admin, bankV, tenantA);
    await bank(bankU, seller, tenantA, '2682');
    await bank(bankB, sellerB, tenantB, '2683'); await markBankVerified(admin, bankB, tenantB);
    await bank(bankT, null, tenantA, '2684'); await admin.query(`UPDATE bank_accounts SET created_by=$2 WHERE id=$1`, [bankT, maker]);   // the org's account: the finance user who added it
    await markBankVerified(admin, bankT, tenantA);
    await bank(bankR, sellerR, tenantR, '2685'); await markBankVerified(admin, bankR, tenantR);
    settlementPurpose = String((await admin.query(`SELECT id FROM lookup_values WHERE type_code='payout_purpose' AND tenant_id IS NULL AND code='settlement'`)).rows[0].id);
    await admin.query(
      `INSERT INTO user_tenant_roles (id, user_id, tenant_id, role_id, kyc_status, is_active)
       SELECT gen_random_uuid(), $1, $2, r.id, 'verified', true FROM roles r WHERE r.code='farmer'
       ON CONFLICT (user_id, tenant_id, role_id) DO NOTHING`, [sellerR, tenantR]);

    const config = new AppConfig({ NODE_ENV: 'test', DATABASE_URL: APP_URL, JWT_ACCESS_SECRET: 'itest-secret-itest-secret', AUTH_HASH_PEPPER: 'itest-pepper-itest-pepper-32x!!', SHARD_COUNT: '1' });
    pools = new PgPoolProvider(config);
    approvals = new PayoutApprovalService(new PgUnitOfWork(pools, new ShardRouter(config)), new PayoutBatchRepository(pools), new OrgWalletReadModel(pools));
  }, 30000);

  afterAll(async () => {
    // nothing of this suite may stay claimable by another suite's cross-tenant claim
    for (const id of mine) await admin?.query(`UPDATE payouts SET status='cancelled' WHERE id=$1 AND status='queued'`, [id]).catch(() => undefined);
    await pools?.onModuleDestroy(); await admin?.end();
  });

  // ── R2-H1 · no payout returns to the queue ────────────────────────────────────────────────────────────────────────────────────
  describe('R2-H1 · a payout never returns to the queue (268.1)', () => {
    it('kv_relay re-queues a CANCELLED payout → 23514 PAYOUT_ILLEGAL_TRANSITION; a REVERSED one too; the owner too', async () => {
      for (const st of ['cancelled', 'reversed'] as const) {
        const p = await payoutIn(st);
        for (const role of ['kv_relay', null]) {
          const r = await as(role, `UPDATE payouts SET status='queued', updated_at=now() WHERE id=$1`, [p]);
          expect([st, role, r.code]).toEqual([st, role, '23514']);
          expect(r.message).toContain('PAYOUT_ILLEGAL_TRANSITION');
        }
        expect((await payout(p)).s).toBe(st);
      }
    });

    it('kv_app re-queues a FAILED payout into another tenant\'s APPROVED batch → 23514 (and into its own tenant\'s approved batch too); the retry re-enters UNBATCHED', async () => {
      const p = await payoutIn('failed');
      const foreign = await approvedBatch(tenantB);
      const own = await approvedBatch(tenantA);
      for (const b of [foreign, own]) {
        const r = await as('kv_app', `UPDATE payouts SET status='queued', batch_id=$2 WHERE id=$1`, [p, b], { tenant: tenantA });
        expect(r.code).toBe('23514');
        expect(r.message).toContain('PAYOUT_ILLEGAL_TRANSITION');
      }
      // and attaching a queued payout to an approved (or a foreign pending) batch afterwards is not ATTACH either
      const q = await newPayout();
      for (const b of [own, await pending(tenantB)]) {
        const r = await as(null, `UPDATE payouts SET batch_id=$2 WHERE id=$1`, [q, b]);
        expect(r.code).toBe('23514');
        expect(r.message).toContain('PAYOUT_IMMUTABLE_FIELD');
      }
      expect(await payout(p)).toMatchObject({ s: 'failed', batch_id: null });
      // the machine's own edge still works: failed → queued, unbatched (requeueFailed's shape)
      expect((await as('kv_app', `UPDATE payouts SET status='queued', batch_id=NULL, auto_attempts=auto_attempts+1, next_retry_at=now() WHERE id=$1`, [p], { tenant: tenantA, commit: false })).code).toBeNull();
    });

    it('a failed payout INSIDE a batch cannot keep its batch on the way back: failed → queued with batch_id unchanged → 23514', async () => {
      const b = await pending();
      const p = await newPayout({ batch: b });
      await decideBatch(admin, b, 'approved', checker);
      await testClockMakeBatchDue(admin, b);
      await admin.query(`UPDATE payouts SET status='processing' WHERE id=$1`, [p]);
      await admin.query(`UPDATE payouts SET status='failed' WHERE id=$1`, [p]);
      const r = await as('kv_app', `UPDATE payouts SET status='queued' WHERE id=$1`, [p], { tenant: tenantA });
      expect(r.code).toBe('23514');
      expect(r.message).toContain('must clear batch_id');
    });

    const pairs = PAYOUT_STATUSES.flatMap((f) => PAYOUT_STATUSES.filter((t) => t !== f).map((t) => [f, t] as const));
    it(`THE PAYOUT MATRIX · all ${pairs.length} (from, to) pairs, generated from payout.state.ts: the DB admits exactly what the machine reaches in one persist, never through queued`, async () => {
      const got: string[] = []; const want: string[] = [];
      for (const [from, to] of pairs) {
        const p = await payoutIn(from);
        // PC-56 FOLLOW-18 (0275, PAYOUT_ATTEMPTS_KEPT): the way back into the queue must count the attempt — the probe writes the move
        // the way requeueFailed does (the counter raised); the same move WITHOUT the count is refused in its own test below.
        const r = await as(null, `UPDATE payouts SET status=$2, auto_attempts = auto_attempts + $3 WHERE id=$1`, [p, to, to === 'queued' ? 1 : 0], { commit: false });
        const admitted = r.code === null;
        if (!admitted) expect([from, to, r.code, r.message]).toEqual([from, to, '23514', expect.stringContaining('PAYOUT_ILLEGAL_TRANSITION')]);
        got.push(`${from}->${to}:${admitted}`); want.push(`${from}->${to}:${payoutDbAdmits(from, to)}`);
      }
      expect(got).toEqual(want);
      // the generated expectation is not vacuous: it admits the multi-step persists real code writes, and refuses every way back
      for (const [f, t] of [['processing', 'reversed'], ['queued', 'success'], ['failed', 'queued']] as const) expect([f, t, payoutDbAdmits(f, t)]).toEqual([f, t, true]);
      for (const [f, t] of [['cancelled', 'queued'], ['reversed', 'queued'], ['success', 'queued'], ['processing', 'queued'], ['reversed', 'success']] as const) expect([f, t, payoutDbAdmits(f, t)]).toEqual([f, t, false]);
    }, 120000);
  });

  // ── FOLLOW-18 (0275) · the attempt counter is durable ────────────────────────────────────────────────────────────────────────────
  describe('FOLLOW-18 · PAYOUT_ATTEMPTS_KEPT (0275): auto_attempts never goes down; failed → queued must raise it', () => {
    it('failed → queued WITHOUT raising the counter → 23514 PAYOUT_ATTEMPTS_KEPT, for kv_relay (status only), kv_app and the owner; raised → admitted', async () => {
      const p = await payoutIn('failed');
      for (const [role, opts] of [['kv_relay', {}], ['kv_app', { tenant: tenantA }], [null, {}]] as const) {
        const r = await as(role, `UPDATE payouts SET status='queued', updated_at=now() WHERE id=$1`, [p], { ...opts, commit: false });
        expect([role, r.code]).toEqual([role, '23514']);
        expect(r.message).toContain('PAYOUT_ATTEMPTS_KEPT (0275)');
      }
      expect((await as('kv_app', `UPDATE payouts SET status='queued', auto_attempts=auto_attempts+1, next_retry_at=now() WHERE id=$1`, [p], { tenant: tenantA, commit: false })).code).toBeNull();
      expect((await payout(p)).s).toBe('failed');
    });
    it('the counter never goes down — on a queued payout, a failed one, for kv_app and the owner', async () => {
      const q = await newPayout();
      await admin.query(`UPDATE payouts SET auto_attempts = 2 WHERE id=$1`, [q]);
      const f = await payoutIn('failed');
      await admin.query(`UPDATE payouts SET auto_attempts = 1 WHERE id=$1`, [f]);
      for (const id of [q, f]) for (const [role, opts] of [['kv_app', { tenant: tenantA }], [null, {}]] as const) {
        const r = await as(role, `UPDATE payouts SET auto_attempts = 0 WHERE id=$1`, [id], { ...opts, commit: false });
        expect([role, r.code, r.message]).toEqual([role, '23514', expect.stringContaining('PAYOUT_ATTEMPTS_KEPT (0275)')]);
      }
    });
  });

  // ── R2-H2 · the two-person rule ───────────────────────────────────────────────────────────────────────────────────────────────
  describe('R2-H2 · the two-person rule, everywhere (268.2)', () => {
    it('a SELF-APPROVAL with the threshold nulled → kv_app 42501 (no grant on the threshold); without touching it, below any threshold → 23514 ck_payout_batch_maker_ne_checker; the owner → 23514', async () => {
      const b = await pending(tenantA, new Date(Date.now() + 3 * HOUR), AMOUNT * 1000n);   // items 0, far below the threshold
      const nulled = await as('kv_app', `UPDATE payout_batches SET checker_threshold_minor=NULL, status='approved', decided_by=prepared_by, decided_at=now() WHERE id=$1`, [b], { tenant: tenantA });
      expect(nulled.code).toBe('42501');
      const self = await as('kv_app', `UPDATE payout_batches SET status='approved', decided_by=prepared_by, decided_at=now() WHERE id=$1`, [b], { tenant: tenantA });
      expect(self.code).toBe('23514');
      expect(self.message).toContain('ck_payout_batch_maker_ne_checker');
      const owner = await as(null, `UPDATE payout_batches SET checker_threshold_minor=NULL, status='approved', decided_by=prepared_by, decided_at=now() WHERE id=$1`, [b]);
      expect(owner.code).toBe('23514');
      // a batch BORN with no threshold is held all the same: the CHECK reads no threshold any more
      const born = await pending(tenantA, new Date(Date.now() + 3 * HOUR), null);
      const r = await as(null, `UPDATE payout_batches SET status='approved', decided_by=prepared_by, decided_at=now() WHERE id=$1`, [born]);
      expect(r.code).toBe('23514');
      expect(r.message).toContain('ck_payout_batch_maker_ne_checker');
      // the maker does not REJECT their own batch either (R-4 binds every decision)
      const rej = await as('kv_app', `UPDATE payout_batches SET status='rejected', decided_by=prepared_by, decided_at=now(), decision_note='the maker withdrawing it, at length' WHERE id=$1`, [born], { tenant: tenantA });
      expect(rej.code).toBe('23514');
      expect(rej.message).toContain('ck_payout_batch_maker_ne_checker');
      expect((await batch(born)).s).toBe('pending_approval');
      // a second person may
      expect((await as('kv_app', `UPDATE payout_batches SET status='approved', decided_by=$2, decided_at=now() WHERE id=$1`, [born, checker], { tenant: tenantA, commit: false })).code).toBeNull();
      // and the CHECK is VALID and unconditional
      const ck = (await admin.query(`SELECT convalidated v, pg_get_constraintdef(oid) d FROM pg_constraint WHERE conrelid='payout_batches'::regclass AND conname='ck_payout_batch_maker_ne_checker'`)).rows[0];
      expect(ck.v).toBe(true);
      expect(ck.d).not.toMatch(/threshold|items_total/);
    });

    it('the REAL service refuses the maker BY NAME at any total — PAYOUT_BATCH_SAME_PERSON (403), approve and reject alike; a second person decides', async () => {
      const p = await newPayout({ tenant: tenantR, user: sellerR, bank: bankR });
      const t0 = new Date();
      const prep = await approvals.prepare(tenantR, makerR, { batchType: `h2_${randomUUID().slice(0, 6)}`, executeAt: new Date(t0.getTime() + 3 * HOUR) } as any, t0);
      expect(prep.claimed).toBe(1);
      expect(prep.needsChecker).toBe(true);
      expect(BigInt(prep.itemsTotalMinor)).toBeLessThan(BigInt(prep.checkerThresholdMinor));   // below the threshold: still two people
      for (const decision of ['approved', 'rejected'] as const) {
        await expect(approvals.decide(tenantR, makerR, prep.batchId, { decision, note: 'the maker deciding their own batch, refused' } as any, t0))
          .rejects.toMatchObject({ code: 'PAYOUT_BATCH_SAME_PERSON', httpStatus: 403 });
      }
      expect((await batch(prep.batchId)).s).toBe('pending_approval');
      const d = await approvals.decide(tenantR, checkerR, prep.batchId, { decision: 'rejected', note: 'HARDEN-2: a second person rejects it' } as any, t0);
      expect(d).toMatchObject({ status: 'rejected', releasedClaims: 1 });
      expect(await payout(p)).toMatchObject({ s: 'queued', batch_id: null });
    });

    it('execute_at pulled EARLIER → kv_app and the owner 23514 PAYOUT_BATCH_EXECUTE_AT_EARLIER (kv_relay / kv_admin 42501); to NULL too; never later either (frozen)', async () => {
      const b = await approvedBatch();
      // PC-56 FOLLOW-16 (0273): kv_app now holds UPDATE (cut_off_at, execute_at) for the run-batch submit's clock, so its refusal moved one
      // layer later — the trigger, by name (it was 42501, no grant). The pull is refused either way; the trigger binds the owner too.
      const asApp = await as('kv_app', `UPDATE payout_batches SET execute_at = now() WHERE id=$1`, [b], { tenant: tenantA });
      expect([asApp.code, asApp.message]).toEqual(['23514', expect.stringContaining('PAYOUT_BATCH_EXECUTE_AT_EARLIER')]);
      for (const v of [`now() - interval '1 hour'`, 'NULL']) {
        const r = await as('kv_app', `UPDATE payout_batches SET execute_at = ${v} WHERE id=$1`, [b], { tenant: tenantA });
        expect([v, r.code, r.message]).toEqual([v, '23514', expect.stringContaining('PAYOUT_BATCH_EXECUTE_AT_EARLIER')]);
      }
      const appLater = await as('kv_app', `UPDATE payout_batches SET execute_at = execute_at + interval '1 day', cut_off_at = cut_off_at + interval '1 day' WHERE id=$1`, [b], { tenant: tenantA });
      expect([appLater.code, appLater.message]).toEqual(['23514', expect.stringContaining('PAYOUT_BATCH_FROZEN_FIELD')]);
      expect((await as('kv_relay', `UPDATE payout_batches SET execute_at = now() WHERE id=$1`, [b])).code).toBe('42501');
      expect((await as('kv_admin', `UPDATE payout_batches SET execute_at = now() WHERE id=$1`, [b])).code).toBe('42501');
      for (const v of [`now() - interval '1 hour'`, 'NULL']) {
        const r = await as(null, `UPDATE payout_batches SET cut_off_at = now() - interval '2 hours', execute_at = ${v} WHERE id=$1`, [b]);
        expect(r.code).toBe('23514');
        expect(r.message).toContain('PAYOUT_BATCH_EXECUTE_AT_EARLIER');
      }
      const later = await as(null, `UPDATE payout_batches SET execute_at = execute_at + interval '1 day' WHERE id=$1`, [b]);
      expect(later.code).toBe('23514');
      expect(later.message).toContain('PAYOUT_BATCH_FROZEN_FIELD');
    });

    it('approved → pending_approval → 23514 PAYOUT_BATCH_ILLEGAL_TRANSITION (kv_app and the owner): a signed batch is never re-opened', async () => {
      const b = await approvedBatch();
      for (const [role, opts] of [['kv_app', { tenant: tenantA }], [null, {}]] as const) {
        const r = await as(role, `UPDATE payout_batches SET status='pending_approval' WHERE id=$1`, [b], opts);
        expect([role, r.code]).toEqual([role, '23514']);
        expect(r.message).toContain('PAYOUT_BATCH_ILLEGAL_TRANSITION');
      }
    });

    it('after INSERT, what the batch IS is frozen — every named column, for the owner too; items_total_minor is written once, at preparation', async () => {
      const b = await approvedBatch();
      const sets: Record<string, string> = {
        tenant_id: `'${tenantB}'`, batch_type: `'h2_other'`, prepared_by: `'${checker}'`, prepared_at: 'now() - interval \'1 day\'',
        cut_off_at: 'cut_off_at - interval \'1 minute\'', checker_threshold_minor: 'NULL', created_at: 'now() - interval \'1 day\'',
        created_by: `'${checker}'`, deleted_at: 'now()', opened_by_admin_id: `'${randomUUID()}'`, items_total_minor: '1',
        decided_by: `'${seller}'`, decided_at: 'now()', decision_note: `'a note written after the decision, refused'`,
      };
      for (const [col, v] of Object.entries(sets)) {
        const r = await as(null, `UPDATE payout_batches SET ${col} = ${v} WHERE id=$1`, [b]);
        expect([col, r.code]).toEqual([col, '23514']);
        expect([col, r.message]).toEqual([col, expect.stringMatching(/PAYOUT_BATCH_FROZEN_FIELD/)]);
      }
      // prepare's own write: items_total_minor once, from 0, while pending — and not twice
      const p = await pending();
      expect((await as('kv_app', `UPDATE payout_batches SET items_total_minor = 123, count = 1, updated_at = now() WHERE id=$1`, [p], { tenant: tenantA })).code).toBeNull();
      const twice = await as('kv_app', `UPDATE payout_batches SET items_total_minor = 999 WHERE id=$1`, [p], { tenant: tenantA });
      expect(twice.code).toBe('23514');
      expect(twice.message).toContain('PAYOUT_BATCH_FROZEN_FIELD');
    });

    it('a batch is born a DRAFT: kv_app INSERT straight into approved (decided) → 23514 PAYOUT_BATCH_INSERT_NOT_DRAFT; kv_relay and kv_admin cannot INSERT at all (42501)', async () => {
      const id = randomUUID();
      const r = await as('kv_app',
        `INSERT INTO payout_batches (id, tenant_id, batch_type, total_minor, count, status, prepared_by, prepared_at, cut_off_at, execute_at, checker_threshold_minor, items_total_minor)
         VALUES ($1,$2,'h2_born',0,0,'approved',$3,now(),now(),now(),NULL,0)`, [id, tenantA, maker], { tenant: tenantA });
      expect(r.code).toBe('23514');
      expect(r.message).toContain('PAYOUT_BATCH_INSERT_NOT_DRAFT');
      const withTotal = await as('kv_app',
        `INSERT INTO payout_batches (id, tenant_id, batch_type, status, prepared_by, prepared_at, items_total_minor) VALUES ($1,$2,'h2_born2','pending_approval',$3,now(),500)`,
        [randomUUID(), tenantA, maker], { tenant: tenantA });
      expect(withTotal.message).toContain('PAYOUT_BATCH_INSERT_NOT_DRAFT');
      for (const role of ['kv_relay', 'kv_admin']) {
        expect([role, (await as(role, `INSERT INTO payout_batches (id, tenant_id, batch_type, status) VALUES ($1,$2,'h2_x','open')`, [randomUUID(), tenantA])).code]).toEqual([role, '42501']);
      }
      expect((await admin.query(`SELECT count(*)::int n FROM payout_batches WHERE id=$1`, [id])).rows[0].n).toBe(0);
    });

    it('a payout is born only into a DRAFT batch of its own tenant: into an approved batch → 23514 PAYOUT_BATCH_NOT_ATTACHABLE; into another tenant\'s pending batch → 23514', async () => {
      for (const b of [await approvedBatch(), await pending(tenantB)]) {
        const id = randomUUID();
        const r = await as('kv_app',
          `INSERT INTO payouts (id, tenant_id, user_id, bank_account_id, purpose_id, amount_minor, currency_code, status, provider_code, idempotency_key, batch_id)
           VALUES ($1,$2,$3,$4,$5,$6,'INR','queued','razorpayx',$7,$8)`,
          [id, tenantA, seller, bankV, settlementPurpose, AMOUNT.toString(), `h2-born:${id}`, b], { tenant: tenantA });
        expect(r.code).toBe('23514');
        expect(r.message).toContain('PAYOUT_BATCH_NOT_ATTACHABLE');
      }
    });

    it('kv_admin keeps exactly its preflight columns (0270, F12-2): the preflight record works on the column grant; the approve / return statements and a tenant decision are refused 42501; the owner meets 0270\'s machine', async () => {
      const id = randomUUID();
      // (prepared_by / prepared_at set: 0143's ck_payout_batch_plane refuses 'returned' / 'approved' without them.)
      // PC-56 FOLLOW-12: HARDEN-2 F1 is CLOSED IN THE ADMIN REALM BY NAME. admin-api payout-ops no longer writes any of the statements
      // below: approve / return of an open batch answer PAYOUT_BATCH_NOT_PENDING before any write, and a pending_approval batch answers
      // PAYOUT_BATCH_PLATFORM_CANNOT_DECIDE (apps/admin-api/.../follow12-payout-decisions.integration.spec.ts pins the named refusals).
      // PC-56 FOLLOW-13 (0270): the database NET beneath them is now TWO layers deep — kv_admin lost the six writerless columns (42501
      // before any row is touched), and 0270's trigger refuses open → approved | returned for every role, the owner included (23514).
      await admin.query(`INSERT INTO payout_batches (id, tenant_id, batch_type, total_minor, count, status, prepared_by, prepared_at) VALUES ($1,$2,$3,0,0,'open',$4,now())`, [id, tenantA, `h2_run_${id.slice(0, 6)}`, maker]);
      const bare = randomUUID();
      await admin.query(`INSERT INTO payout_batches (id, tenant_id, batch_type, total_minor, count, status) VALUES ($1,$2,$3,0,0,'open')`, [bare, tenantA, `h2_bare_${bare.slice(0, 6)}`]);
      // the real run batch's shape (no maker recorded): the old return statement no longer passes the grant
      const bareRet = await as('kv_admin', `UPDATE payout_batches SET status='returned', returned_by_admin_id=$2, returned_at=now(), return_reason='returned by the HARDEN-2 admin probe', updated_at=now() WHERE id=$1`, [bare, randomUUID()], { tenant: tenantA, commit: false });
      expect(bareRet.code).toBe('42501');
      expect((await as('kv_admin', `UPDATE payout_batches SET decided_by=$2, decided_at=now() WHERE id=$1`, [id, checker])).code).toBe('42501');
      // the one admin write left — the preflight record — still passes the column grant
      const pre = await as('kv_admin', `UPDATE payout_batches SET preflight='{}'::jsonb, preflight_at=now(), updated_at=now() WHERE id=$1 RETURNING id`, [id], { tenant: tenantA, commit: false });
      expect([pre.code, pre.rows.length]).toEqual([null, 1]);
      // the old returnBatch / approveBatch statements: refused by the grant (42501), each column on its own too
      const ret = await as('kv_admin', `UPDATE payout_batches SET status='returned', returned_by_admin_id=$2, returned_at=now(), return_reason='returned by the HARDEN-2 admin probe', updated_at=now() WHERE id=$1 AND status='open' RETURNING id`, [id, randomUUID()], { tenant: tenantA, commit: false });
      expect([ret.code, ret.rows.length]).toEqual(['42501', 0]);
      const appr = await as('kv_admin', `UPDATE payout_batches SET status='approved', approved_by_admin_id=$2, approved_at=now(), preflight='{}'::jsonb, preflight_at=now(), updated_at=now() WHERE id=$1 AND status='open'`, [id, randomUUID()], { tenant: tenantA, commit: false });
      expect(appr.code).toBe('42501');
      for (const [col, v] of [['status', `'open'`], ['approved_by_admin_id', 'NULL'], ['approved_at', 'NULL'], ['returned_by_admin_id', 'NULL'], ['returned_at', 'NULL'], ['return_reason', 'NULL']]) {
        expect([col, (await as('kv_admin', `UPDATE payout_batches SET ${col}=${v} WHERE id=$1`, [id], { tenant: tenantA, commit: false })).code]).toEqual([col, '42501']);
      }
      // beneath the grant, 0270's machine: the owner (every privilege) is refused both admin edges by name, and the evidence columns are frozen
      const ownRet = await as(null, `UPDATE payout_batches SET status='returned', returned_by_admin_id=$2, returned_at=now(), return_reason='returned by the FOLLOW-13 owner probe' WHERE id=$1`, [id, randomUUID()], { commit: false });
      expect([ownRet.code, ownRet.message]).toEqual(['23514', expect.stringContaining('PAYOUT_BATCH_ILLEGAL_TRANSITION (0270)')]);
      const ownAppr = await as(null, `UPDATE payout_batches SET status='approved', approved_by_admin_id=$2, approved_at=now() WHERE id=$1`, [id, randomUUID()], { commit: false });
      expect([ownAppr.code, ownAppr.message]).toEqual(['23514', expect.stringContaining('PAYOUT_BATCH_ILLEGAL_TRANSITION (0270)')]);
      const ownEvidence = await as(null, `UPDATE payout_batches SET approved_by_admin_id=$2 WHERE id=$1`, [id, randomUUID()], { commit: false });
      expect([ownEvidence.code, ownEvidence.message]).toEqual(['23514', expect.stringContaining('PAYOUT_BATCH_FROZEN_FIELD (0270)')]);
      // an open batch is never approved by a tenant column
      const t = await as(null, `UPDATE payout_batches SET status='approved', decided_by=$2, decided_at=now() WHERE id=$1`, [id, checker]);
      expect(t.code).toBe('23514');
      expect(t.message).toContain('PAYOUT_BATCH_ILLEGAL_TRANSITION');
      expect((await batch(id)).s).toBe('open');
    });

    const bpairs = BATCH_STATUSES_DB.flatMap((f) => BATCH_STATUSES_DB.filter((t) => t !== f).map((t) => [f, t] as const));
    it(`THE BATCH MATRIX · all ${bpairs.length} (from, to) pairs, generated from payout-batch.state.ts (+ the one named edge; 0270 refuses the admin two)`, async () => {
      const adminId = randomUUID();
      const reason = 'returned by the HARDEN-2 matrix walk';
      /** A batch arranged into `st` along legal edges, as the owner. */
      const batchIn = async (st: string): Promise<string> => {
        const id = randomUUID();
        const type = `h2m_${id.slice(0, 8)}`;
        if (['open', 'returned'].includes(st)) {
          // prepared_by / prepared_at set so 0143's plane CHECK admits 'returned' (see the kv_admin probe above)
          await admin.query(`INSERT INTO payout_batches (id, tenant_id, batch_type, status, prepared_by, prepared_at) VALUES ($1,$2,$3,'open',$4,now())`, [id, tenantA, type, maker]);
          // PC-56 FOLLOW-13: since 0270 NO role can move a batch into 'returned' (the edge has no writer), so a historic returned row is
          // arranged with the triggers off for this one UPDATE (the relay gate's fixture pattern) — the walk below still judges every move OUT of it.
          if (st === 'returned') {
            const c = await admin.connect();
            try {
              await c.query('BEGIN'); await c.query('SET LOCAL session_replication_role = replica');
              await c.query(`UPDATE payout_batches SET status='returned', returned_by_admin_id=$2, returned_at=now(), return_reason=$3 WHERE id=$1`, [id, adminId, reason]);
              await c.query('COMMIT');
            } catch (e) { await c.query('ROLLBACK').catch(() => undefined); throw e; } finally { c.release(); }
          }
          return id;
        }
        await arrangePendingBatch(admin, { id, tenant: tenantA, maker, executeAt: new Date(Date.now() - 60_000), batchType: type });
        if (st === 'pending_approval') return id;
        if (st === 'rejected') { await decideBatch(admin, id, 'rejected', checker); return id; }
        if (st === 'expired') { await admin.query(`UPDATE payout_batches SET status='expired' WHERE id=$1`, [id]); return id; }
        await decideBatch(admin, id, 'approved', checker);
        if (st === 'approved') return id;
        if (st === 'failed') { await admin.query(`UPDATE payout_batches SET status='failed' WHERE id=$1`, [id]); return id; }
        await admin.query(`UPDATE payout_batches SET status='executing' WHERE id=$1`, [id]);
        if (st === 'executing') return id;
        await admin.query(`UPDATE payout_batches SET status='executed', executed_at=now() WHERE id=$1`, [id]);
        return id;
      };
      /** The evidence a real writer sends WITH that move (so a refusal is the machine's, not a missing column). */
      const setFor = (from: string, to: string): string => {
        if (to === 'approved') return from === 'open' ? `status='approved', approved_by_admin_id='${adminId}', approved_at=now()` : `status='approved', decided_by='${checker}', decided_at=now()`;
        if (to === 'rejected') return `status='rejected', decided_by='${checker}', decided_at=now(), decision_note='rejected by the HARDEN-2 matrix walk'`;
        if (to === 'returned') return `status='returned', returned_by_admin_id='${adminId}', returned_at=now(), return_reason='${reason}'`;
        if (to === 'executed') return `status='executed', executed_at=now()`;
        return `status='${to}'`;
      };
      // The one admitted edge the 0174 evidence CHECK still refuses: an open run batch cannot execute unsigned (approve it first).
      // (Until 0270 the admin realm's open → approved was admitted by the trigger and refused by 0143's decision-shape CHECK; 0270's
      // trigger now refuses it first, by name — PAYOUT_BATCH_ILLEGAL_TRANSITION — with open → returned.)
      const CHECK_REFUSES: Record<string, string> = { 'open->executing': 'ck_payout_batch_approval_evidence' };
      const got: string[] = []; const want: string[] = [];
      for (const [from, to] of bpairs) {
        const id = await batchIn(from);
        const r = await as(null, `UPDATE payout_batches SET ${setFor(from, to)} WHERE id=$1`, [id], { commit: false });
        const key = `${from}->${to}`;
        if (CHECK_REFUSES[key]) {
          expect([key, r.code, r.message]).toEqual([key, '23514', expect.stringContaining(CHECK_REFUSES[key])]);
          got.push(`${key}:${true}`);
        } else {
          if (r.code !== null) expect([key, r.code, r.message]).toEqual([key, '23514', expect.stringMatching(/PAYOUT_BATCH_(ILLEGAL_TRANSITION|TERMINAL)/)]);
          got.push(`${key}:${r.code === null}`);
        }
        want.push(`${key}:${batchDbAdmits(from, to)}`);
      }
      expect(got).toEqual(want);
      expect(batchDbAdmits('approved', 'pending_approval')).toBe(false);
      expect(batchDbAdmits('pending_approval', 'executing')).toBe(false);
      expect([batchDbAdmits('open', 'approved'), batchDbAdmits('open', 'returned')]).toEqual([false, false]);   // FOLLOW-13 (0270)
    }, 180000);

    // PC-56 FOLLOW-17b (0274, Law 9 — the lead's one widening): RELEASE (batch_id → NULL, staying queued) is admitted from an EXPIRED batch
    // as it was from a rejected one — an expired batch is a decision nobody took. Every other status stays REFUSED, for kv_app (the reject
    // path's role) and the owner alike: above all approved / executing / executed / failed, where a checker signed for that list.
    const RELEASE_FROM = ['rejected', 'expired'];
    it(`THE RELEASE MATRIX · the reject path's release SQL from a batch in each of ${BATCH_STATUSES_DB.length} statuses: admitted from ${RELEASE_FROM.join(' and ')} ONLY`, async () => {
      const adminId = randomUUID();
      /** A batch holding ONE queued payout (born into it while it was a draft), then moved into `st` along legal edges, as the owner. */
      const batchWithPayout = async (st: string): Promise<{ b: string; p: string }> => {
        const b = randomUUID();
        if (['open', 'returned'].includes(st)) {
          await admin.query(`INSERT INTO payout_batches (id, tenant_id, batch_type, status, prepared_by, prepared_at) VALUES ($1,$2,$3,'open',$4,now())`, [b, tenantA, `h2r_${b.slice(0, 8)}`, maker]);
          const p = await newPayout({ batch: b });
          if (st === 'returned') {   // no role may move a batch into 'returned' since 0270: a historic row, arranged with the triggers off (as above)
            const c = await admin.connect();
            try {
              await c.query('BEGIN'); await c.query('SET LOCAL session_replication_role = replica');
              await c.query(`UPDATE payout_batches SET status='returned', returned_by_admin_id=$2, returned_at=now(), return_reason='returned by the FOLLOW-17b release matrix' WHERE id=$1`, [b, adminId]);
              await c.query('COMMIT');
            } catch (e) { await c.query('ROLLBACK').catch(() => undefined); throw e; } finally { c.release(); }
          }
          return { b, p };
        }
        await arrangePendingBatch(admin, { id: b, tenant: tenantA, maker, executeAt: new Date(Date.now() + 3 * HOUR), batchType: `h2r_${b.slice(0, 8)}` });
        const p = await newPayout({ batch: b });
        if (st === 'rejected') await decideBatch(admin, b, 'rejected', checker);
        else if (st === 'expired') await admin.query(`UPDATE payout_batches SET status='expired' WHERE id=$1`, [b]);
        else if (st !== 'pending_approval') {
          await decideBatch(admin, b, 'approved', checker);
          if (st === 'failed') await admin.query(`UPDATE payout_batches SET status='failed' WHERE id=$1`, [b]);
          if (st === 'executing' || st === 'executed') await admin.query(`UPDATE payout_batches SET status='executing' WHERE id=$1`, [b]);
          if (st === 'executed') await admin.query(`UPDATE payout_batches SET status='executed', executed_at=now() WHERE id=$1`, [b]);
        }
        expect([st, (await batch(b)).s]).toEqual([st, st]);
        return { b, p };
      };
      const RELEASE = `UPDATE payouts SET batch_id=NULL, updated_at=now() WHERE tenant_id=$1 AND batch_id=$2 AND status='queued' RETURNING id`;   // PayoutBatchRepository.releaseClaims
      const got: string[] = []; const want: string[] = [];
      for (const st of BATCH_STATUSES_DB) {
        const { b, p } = await batchWithPayout(st);
        for (const [role, opts] of [['kv_app', { tenant: tenantA }], [null, {}]] as const) {
          const r = await as(role, RELEASE, [tenantA, b], { ...opts, commit: false });
          const admitted = r.code === null && r.rows.length === 1;
          if (r.code !== null) expect([st, role, r.code, r.message]).toEqual([st, role, '23514', expect.stringContaining('PAYOUT_IMMUTABLE_FIELD (0260, 0268)')]);
          got.push(`${st}/${role ?? 'owner'}:${admitted}`); want.push(`${st}/${role ?? 'owner'}:${RELEASE_FROM.includes(st)}`);
        }
        expect(await payout(p)).toMatchObject({ s: 'queued', batch_id: b });   // every probe rolled back
      }
      expect(got).toEqual(want);
      // not vacuous: the signed statuses are in the walk, and refused
      for (const st of ['approved', 'executing', 'executed', 'failed']) expect(want).toContain(`${st}/kv_app:false`);
      // and the expired release, committed, leaves the payout exactly as a rejection does: queued, unbatched, amount unchanged
      const { b, p } = await batchWithPayout('expired');
      expect((await as('kv_app', RELEASE, [tenantA, b], { tenant: tenantA })).rows.length).toBe(1);
      expect(await payout(p)).toEqual({ s: 'queued', batch_id: null });
      expect((await admin.query(`SELECT amount_minor::text a FROM payouts WHERE id=$1`, [p])).rows[0].a).toBe(AMOUNT.toString());
    }, 180000);
    // PC-56 FOLLOW-18 (0275, Law 9 — the lead's D-1): from a SIGNED batch (approved / executing) the release is admitted ONLY for a payout
    // that was NEVER SENT, and ONLY more than 72 h past the batch's execute_at — checked by the trigger, for kv_app (the stall-release path's
    // role) and the owner alike. Any mark of having been out of the queue (an attempt, a provider reference, a failure, a backoff) refuses it.
    it('THE STALL RELEASE MATRIX · approved / executing × {before execute_at, 10 h past, 80 h past} × {never sent, each of the five marks}: admitted ONLY never-sent, past 72 h', async () => {
      const MARKS: Record<string, string | null> = {
        never_sent: null,
        attempt: `auto_attempts = 1`,
        provider_ref: `gateway_payout_id = 'pout_f18_' || left(id::text, 8)`,
        failure_code: `failure_code = 'gateway_timeout'`,
        failure_reason: `failure_reason = 'timed out at the provider'`,
        backoff: `auto_attempts = 1, next_retry_at = now() - interval '1 minute'`,
      };
      const AGES: Array<[string, number | null]> = [['not_due', null], ['10h_past', 10], ['80h_past', 80]];
      const RELEASE = `UPDATE payouts SET batch_id=NULL, updated_at=now() WHERE tenant_id=$1 AND batch_id=$2 AND status='queued' RETURNING id`;
      const got: string[] = []; const want: string[] = [];
      for (const st of ['approved', 'executing'] as const) for (const [age, hours] of AGES) for (const [mark, set] of Object.entries(MARKS)) {
        const b = await arrangePendingBatch(admin, { tenant: tenantA, maker, executeAt: new Date(Date.now() + 3 * HOUR), batchType: `h2s_${randomUUID().slice(0, 8)}` });
        const p = await newPayout({ batch: b });
        await decideBatch(admin, b, 'approved', checker);
        if (st === 'executing') await admin.query(`UPDATE payout_batches SET status='executing' WHERE id=$1`, [b]);
        if (hours !== null) await testClockAgeBatch(admin, b, hours);
        if (set) await admin.query(`UPDATE payouts SET ${set} WHERE id=$1`, [p]);
        for (const [role, opts] of [['kv_app', { tenant: tenantA }], [null, {}]] as const) {
          const r = await as(role, RELEASE, [tenantA, b], { ...opts, commit: false });
          const admitted = r.code === null && r.rows.length === 1;
          if (r.code !== null) expect([st, age, mark, role, r.code, r.message]).toEqual([st, age, mark, role, '23514', expect.stringContaining('PAYOUT_IMMUTABLE_FIELD (0260, 0268)')]);
          got.push(`${st}/${age}/${mark}/${role ?? 'owner'}:${admitted}`);
          want.push(`${st}/${age}/${mark}/${role ?? 'owner'}:${age === '80h_past' && mark === 'never_sent'}`);
        }
        expect(await payout(p)).toMatchObject({ s: 'queued', batch_id: b });   // every probe rolled back
        await admin.query(`UPDATE payout_batches SET status='executed', executed_at=now() WHERE id=$1 AND status IN ('approved','executing')`, [b]).catch(() => undefined);
      }
      expect(got).toEqual(want);
      // not vacuous: the admitted cell is in the walk for both signed statuses, and so is every refused mark past the grace
      for (const st of ['approved', 'executing']) {
        expect(want).toContain(`${st}/80h_past/never_sent/kv_app:true`);
        for (const mark of Object.keys(MARKS).filter((m) => m !== 'never_sent')) expect(want).toContain(`${st}/80h_past/${mark}/kv_app:false`);
      }
      // a CLOSED batch never releases, however old and however unsent (executed): history
      const b = await arrangePendingBatch(admin, { tenant: tenantA, maker, executeAt: new Date(Date.now() + 3 * HOUR), batchType: `h2s_${randomUUID().slice(0, 8)}` });
      await newPayout({ batch: b });
      await decideBatch(admin, b, 'approved', checker);
      await testClockAgeBatch(admin, b, 80);
      await admin.query(`UPDATE payout_batches SET status='executing' WHERE id=$1`, [b]);
      await admin.query(`UPDATE payout_batches SET status='executed', executed_at=now() WHERE id=$1`, [b]);
      expect((await as('kv_app', RELEASE, [tenantA, b], { tenant: tenantA, commit: false })).message).toContain('PAYOUT_IMMUTABLE_FIELD (0260, 0268)');
    }, 300000);
  });

  // ── R2-M3 · search_path ───────────────────────────────────────────────────────────────────────────────────────────────────────
  describe('R2-M3 · every plpgsql trigger function searches public, pg_temp (268.3)', () => {
    it('no plpgsql trigger function in public (outside an extension) is left without SET search_path = public, pg_temp', async () => {
      const bad = (await admin.query(
        `SELECT p.proname FROM pg_proc p JOIN pg_language l ON l.oid = p.prolang
          WHERE p.pronamespace = 'public'::regnamespace AND p.prorettype = 'trigger'::regtype AND l.lanname = 'plpgsql'
            AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e')
            AND NOT (coalesce(p.proconfig, '{}') @> ARRAY['search_path=public, pg_temp']) ORDER BY 1`)).rows.map((r) => r.proname);
      expect(bad).toEqual([]);
      const n = (await admin.query(`SELECT count(*)::int n FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang WHERE p.pronamespace='public'::regnamespace AND p.prorettype='trigger'::regtype AND l.lanname='plpgsql'`)).rows[0].n;
      expect(n).toBeGreaterThan(150);
    });

    it('TEMP-shadow probe · trg_bank_accounts_penny_rule: a TEMP bank_account_validations saying "verified" does not pass a forged result → 23514 BANK_RESULT_WITHOUT_CHECK', async () => {
      const fake = randomUUID();
      const r = await as('kv_app', `UPDATE bank_accounts SET penny_validation_id=$2, penny_name_result='match', penny_verified_at=now() WHERE id=$1`, [bankU, fake], {
        tenant: tenantA,
        pre: [`CREATE TEMP TABLE bank_account_validations (id uuid, bank_account_id uuid, status text) ON COMMIT DROP`,
              `INSERT INTO pg_temp.bank_account_validations VALUES ('${fake}', '${bankU}', 'verified')`] });
      expect(r.code).toBe('23514');
      expect(r.message).toContain('BANK_RESULT_WITHOUT_CHECK');
      expect((await admin.query(`SELECT penny_name_result, kv_payout_destination_verified(id) ok FROM bank_accounts WHERE id=$1`, [bankU])).rows[0]).toEqual({ penny_name_result: null, ok: false });
    });

    it('TEMP-shadow probe · assert_instructor_agreement_parties: a TEMP instructors naming someone else does not let an instructor offer their own agreement → 23514', async () => {
      const instr = randomUUID(); const u = await makeUser(admin);
      await admin.query(`INSERT INTO instructors (id, user_id, tenant_id) VALUES ($1,$2,$3)`, [instr, u, tenantA]);
      const r = await as('kv_app',
        `INSERT INTO instructor_agreements (tenant_id, instructor_id, version, instructor_share_bps, tenant_share_bps, platform_share_bps, offered_by)
         VALUES ($1,$2,1,8000,1500,500,$3)`, [tenantA, instr, u], {
          tenant: tenantA,
          pre: [`CREATE TEMP TABLE instructors (id uuid, user_id uuid, tenant_id uuid) ON COMMIT DROP`,
                `INSERT INTO pg_temp.instructors VALUES ('${instr}', '${checker}', '${tenantA}')`] });
      expect(r.code).toBe('23514');
      expect(r.message).toContain('cannot offer their own agreement');
    });
  });

  // ── R2-M4 · the ₹1 check is never forgotten ───────────────────────────────────────────────────────────────────────────────────
  describe('R2-M4 · penny_validation_id is never cleared (268.4)', () => {
    it('kv_app clearing penny_validation_id on a checked account → 23514 BANK_ACCOUNT_CHECK_NOT_CLEARABLE (the owner too); the erasure (deleted_at in the same UPDATE) still may', async () => {
      const id = randomUUID();
      await admin.query(`INSERT INTO bank_accounts (id, user_id, tenant_id, account_kind, account_last4, ifsc, holder_name, vault_ref) VALUES ($1,$2,$3,'bank','2686','TEST0000268','Payee','fa_m4')`, [id, seller, tenantA]);
      await markBankVerified(admin, id, tenantA);
      for (const [role, opts] of [['kv_app', { tenant: tenantA }], [null, {}]] as const) {
        const r = await as(role, `UPDATE bank_accounts SET penny_validation_id=NULL, penny_verified_at=NULL, penny_name_result=NULL WHERE id=$1`, [id], opts);
        expect([role, r.code]).toEqual([role, '23514']);
        expect(r.message).toContain('BANK_ACCOUNT_CHECK_NOT_CLEARABLE');
      }
      expect((await admin.query(`SELECT penny_validation_id IS NOT NULL kept FROM bank_accounts WHERE id=$1`, [id])).rows[0].kept).toBe(true);
      // the executor's own statement (0245/0256) never touches the penny columns — it still runs
      expect((await as(null, `UPDATE bank_accounts SET vault_ref = 'erased:' || id::text, upi_id = NULL, account_last4 = NULL, ifsc = NULL, holder_name = NULL,
                                        is_primary = false, deleted_at = coalesce(deleted_at, now()) WHERE id=$1`, [id], { commit: false })).code).toBeNull();
      // and the named exception: an erasure (deleted_at in the same UPDATE) MAY clear the check with its result
      expect((await as(null, `UPDATE bank_accounts SET vault_ref = 'erased:' || id::text, penny_validation_id = NULL, penny_name_result = NULL, penny_verified_at = NULL,
                                        is_primary = false, deleted_at = coalesce(deleted_at, now()) WHERE id=$1`, [id], { commit: false })).code).toBeNull();
    });
  });

  // ── R2-M5 · the payee's own account ───────────────────────────────────────────────────────────────────────────────────────────
  describe('R2-M5 · a payout goes only to the payee\'s own account (268.1, 268.5)', () => {
    const insert = (role: string | null, o: { user: string | null; bank: string; tenant?: string }) => {
      const id = randomUUID();
      return as(role,
        `INSERT INTO payouts (id, tenant_id, user_id, bank_account_id, purpose_id, amount_minor, currency_code, status, provider_code, idempotency_key)
         VALUES ($1,$2,$3,$4,$5,$6,'INR','queued','razorpayx',$7)`,
        [id, o.tenant ?? tenantA, o.user, o.bank, settlementPurpose, AMOUNT.toString(), `h2-m5:${id}`], { tenant: o.tenant ?? tenantA, commit: false });
    };
    it('a payout to ANOTHER person\'s verified account → 23514 PAYOUT_DESTINATION_NOT_PAYEES (kv_app and the owner); an organisation payout only to the organisation\'s own account', async () => {
      for (const role of ['kv_app', null]) {
        const r = await insert(role, { user: seller, bank: bankB });
        expect([role, r.code]).toEqual([role, '23514']);
        expect(r.message).toContain('PAYOUT_DESTINATION_NOT_PAYEES');
      }
      expect((await insert(null, { user: seller, bank: bankT })).message).toContain('PAYOUT_DESTINATION_NOT_PAYEES');   // a person, paid to the org's account
      expect((await insert(null, { user: null, bank: bankV })).message).toContain('PAYOUT_DESTINATION_NOT_PAYEES');     // the org, paid to a person's account
      expect((await insert(null, { user: null, bank: bankB, tenant: tenantA })).message).toContain('PAYOUT_DESTINATION_NOT_PAYEES');
      expect((await insert('kv_app', { user: seller, bank: bankV })).code).toBeNull();
      expect((await insert('kv_app', { user: null, bank: bankT })).code).toBeNull();
    });

    it('a queued payout that names a stranger\'s account (one that predates 0268) cannot be PAID: queued → processing / success → 23514; cancelling it still works', async () => {
      const c = await admin.connect();
      try {
        await c.query('BEGIN');
        const id = randomUUID();
        // arrange the pre-0268 row as the owner, with the row triggers off for this INSERT only; then judge the exit as kv_relay
        await c.query(`SET LOCAL session_replication_role = replica`);
        await c.query(
          `INSERT INTO payouts (id, tenant_id, user_id, bank_account_id, purpose_id, amount_minor, currency_code, status, provider_code, idempotency_key)
           VALUES ($1,$2,$3,$4,$5,$6,'INR','queued','razorpayx',$7)`, [id, tenantA, seller, bankB, settlementPurpose, AMOUNT.toString(), `h2-m5x:${id}`]);
        await c.query(`SET LOCAL session_replication_role = origin`);
        await c.query(`SET LOCAL ROLE kv_relay`);
        for (const to of ['processing', 'success']) {
          await c.query('SAVEPOINT s');
          const e = await c.query(`UPDATE payouts SET status='${to}' WHERE id=$1`, [id]).then(() => null, (err) => err);
          expect([to, e?.code]).toEqual([to, '23514']);
          expect(e?.message).toContain('PAYOUT_DESTINATION_NOT_PAYEES');
          await c.query('ROLLBACK TO SAVEPOINT s');
        }
        expect((await c.query(`UPDATE payouts SET status='cancelled' WHERE id=$1`, [id])).rowCount).toBe(1);
      } finally { await c.query('ROLLBACK'); c.release(); }
    });

    it('kv_payout_destination_owned is a pinned SECURITY DEFINER, not executable by PUBLIC', async () => {
      const f = (await admin.query(`SELECT prosecdef d, proconfig c, has_function_privilege('kv_readonly', oid, 'EXECUTE') ro, has_function_privilege('kv_relay', oid, 'EXECUTE') relay
                                      FROM pg_proc WHERE oid = 'kv_payout_destination_owned(uuid,uuid,uuid)'::regprocedure`)).rows[0];
      expect(f).toEqual({ d: true, c: ['search_path=public, pg_temp'], ro: false, relay: true });
    });
  });

  // ── R2-M6 · DSR ───────────────────────────────────────────────────────────────────────────────────────────────────────────────
  describe('R2-M6 · a DSR is completed only by the executor; a tenant never rejects a member\'s request (268.6)', () => {
    const dsr = async (user: string, type: string, status = 'open'): Promise<string> => {
      const id = randomUUID();
      await admin.query(`INSERT INTO data_subject_requests (id, user_id, request_type, status) VALUES ($1,$2,$3,'open')`, [id, user, type]);
      if (status !== 'open') await admin.query(`UPDATE data_subject_requests SET status=$2 WHERE id=$1`, [id, status]);
      return id;
    };
    it('kv_app sets an erasure request COMPLETED — as its own subject even → 23514 DSR_ERASURE_COMPLETED_BY_EXECUTOR; kv_relay and kv_admin too', async () => {
      const u = await makeUser(admin);
      const id = await dsr(u, 'erasure', 'in_progress');
      const app = await as('kv_app', `UPDATE data_subject_requests SET status='completed', updated_at=now() WHERE id=$1 RETURNING id`, [id], { user: u });
      expect(app.code).toBe('23514');
      expect(app.message).toContain('DSR_ERASURE_COMPLETED_BY_EXECUTOR');
      for (const role of ['kv_relay', 'kv_admin']) {
        const r = await as(role, `UPDATE data_subject_requests SET status='completed', updated_at=now() WHERE id=$1`, [id]);
        expect([role, r.code]).toEqual([role, '23514']);
        expect(r.message).toContain('DSR_ERASURE_COMPLETED_BY_EXECUTOR');
      }
      expect((await admin.query(`SELECT status FROM data_subject_requests WHERE id=$1`, [id])).rows[0].status).toBe('in_progress');
      // the executor (the table owner, inside 0245's definer) still completes it
      expect((await as(null, `UPDATE data_subject_requests SET status='completed', completed_at=now() WHERE id=$1`, [id], { commit: false })).code).toBeNull();
    });

    it('a TENANT session (another person, same organisation) rejecting a member\'s request → 23514 DSR_ROLE_MAY_NOT_MOVE; the platform (kv_admin) may', async () => {
      const member = await makeUser(admin); const officer = await makeUser(admin);
      await admin.query(`INSERT INTO user_tenant_roles (id, user_id, tenant_id, role_id, is_active) SELECT gen_random_uuid(), $1, $2, r.id, true FROM roles r WHERE r.code='farmer'`, [member, tenantA]);
      const id = await dsr(member, 'access');
      const seen = await as('kv_app', `SELECT count(*)::int n FROM data_subject_requests WHERE id=$1`, [id], { tenant: tenantA, user: officer, commit: false });
      expect(seen.rows[0].n).toBe(1);                         // the probe is real: RLS lets the tenant session SEE the row
      const r = await as('kv_app', `UPDATE data_subject_requests SET status='rejected', resolution='the organisation refuses' WHERE id=$1`, [id], { tenant: tenantA, user: officer });
      expect(r.code).toBe('23514');
      expect(r.message).toContain('DSR_ROLE_MAY_NOT_MOVE');
      const start = await as('kv_app', `UPDATE data_subject_requests SET status='in_progress' WHERE id=$1`, [id], { tenant: tenantA, user: officer });
      expect(start.message).toContain('DSR_ROLE_MAY_NOT_MOVE');
      expect((await as('kv_admin', `UPDATE data_subject_requests SET status='rejected', rejection_ground='manifestly_unfounded', updated_at=now() WHERE id=$1`, [id], { commit: false })).code).toBeNull();
    });

    it('what still works: kv_relay starts a request (open → in_progress) and nothing else; the subject completes their own PORTABILITY export', async () => {
      const u = await makeUser(admin);
      const e = await dsr(u, 'erasure');
      expect((await as('kv_relay', `UPDATE data_subject_requests SET status='in_progress', updated_at=now() WHERE id=$1`, [e], { commit: false })).code).toBeNull();
      const rej = await as('kv_relay', `UPDATE data_subject_requests SET status='rejected', updated_at=now() WHERE id=$1`, [e]);
      expect(rej.message).toContain('DSR_ROLE_MAY_NOT_MOVE');
      const p = await dsr(u, 'portability', 'in_progress');
      expect((await as('kv_app', `UPDATE data_subject_requests SET status='completed', updated_at=now() WHERE id=$1`, [p], { user: u, commit: false })).code).toBeNull();
      const other = await makeUser(admin);
      const notMine = await as('kv_app', `UPDATE data_subject_requests SET status='completed' WHERE id=$1`, [p], { user: other });
      expect(notMine.code).toBeNull();                        // RLS: another person's session does not even see it …
      expect((await admin.query(`SELECT status FROM data_subject_requests WHERE id=$1`, [p])).rows[0].status).toBe('in_progress');   // … and nothing moved
    });
  });

  // ── R2-M7 · a seat is never re-pointed ────────────────────────────────────────────────────────────────────────────────────────
  describe('R2-M7 · user_tenant_roles: user_id and tenant_id are frozen (268.7)', () => {
    it('a DESK seat re-pointed to another person or organisation → 23514 USER_TENANT_ROLE_SEAT_FROZEN (kv_app, kv_admin, the owner)', async () => {
      const agent = await makeUser(admin); const other = await makeUser(admin);
      const seat = (await admin.query(
        `INSERT INTO user_tenant_roles (user_id, tenant_id, role_id, is_active, approved_at) SELECT $1, $2, id, true, now() FROM roles WHERE code='support_agent' RETURNING id`,
        [agent, tenantA])).rows[0].id as string;
      for (const [col, v] of [['user_id', other], ['tenant_id', tenantB]] as const) {
        for (const [role, opts] of [['kv_app', { tenant: tenantA }], ['kv_admin', { tenant: tenantA }], [null, {}]] as const) {
          // the probe is real: the role SEES the seat (RLS), so a refusal is the trigger's, not an empty UPDATE
          expect([role, (await as(role, `SELECT count(*)::int n FROM user_tenant_roles WHERE id=$1`, [seat], { ...opts, commit: false })).rows[0]?.n]).toEqual([role, 1]);
          const r = await as(role, `UPDATE user_tenant_roles SET ${col}=$2 WHERE id=$1`, [seat, v], opts);
          expect([col, role, r.code]).toEqual([col, role, '23514']);
          expect(r.message).toContain('USER_TENANT_ROLE_SEAT_FROZEN');
        }
      }
      expect((await admin.query(`SELECT user_id, tenant_id FROM user_tenant_roles WHERE id=$1`, [seat])).rows[0]).toEqual({ user_id: agent, tenant_id: tenantA });
      await admin.query(`UPDATE user_tenant_roles SET is_active=false WHERE id=$1`, [seat]);
    });
  });

  // ── R2-L3 / 0252 · subscriptions, sms_spend_daily, the money-notice approver ─────────────────────────────────────────────────
  describe('R2-L3 / 0252 · the remaining grants and the money-notice approver (268.8, 268.9)', () => {
    it('kv_relay on subscriptions: the plan-change job\'s columns update; status / tenant_id / INSERT → 42501', async () => {
      expect((await as('kv_relay', `UPDATE subscriptions SET plan_id=plan_id, price_minor=price_minor, pending_plan_id=NULL, pending_price_minor=NULL, pending_effective_date=NULL, pending_reason=NULL, updated_at=now() WHERE false`, [], { commit: false })).code).toBeNull();
      for (const sql of [`UPDATE subscriptions SET status=status WHERE false`, `UPDATE subscriptions SET tenant_id=tenant_id WHERE false`,
                         `INSERT INTO subscriptions (id) SELECT gen_random_uuid() WHERE false`]) {
        expect([sql, (await as('kv_relay', sql, [], { commit: false })).code]).toEqual([sql, '42501']);
      }
    });

    it('sms_spend_daily: DELETE refused for kv_app (42501) and the owner (SMS_SPEND_SHAPE); the key, refused and the alert stamps hold; the reserve / release shapes still work', async () => {
      const day = '2099-12-0' + (1 + Math.floor(Math.random() * 8));
      await admin.query(`INSERT INTO sms_spend_daily (day, scope) VALUES ($1, 'platform') ON CONFLICT DO NOTHING`, [day]);
      const app = (sql: string, params: unknown[] = [day]) => as('kv_app', sql, params, { commit: false });
      expect((await app(`DELETE FROM sms_spend_daily WHERE day=$1`)).code).toBe('42501');
      const del = await as(null, `DELETE FROM sms_spend_daily WHERE day=$1`, [day], { commit: false });
      expect(del.code).toBe('42501');
      expect(del.message).toContain('SMS_SPEND_SHAPE');
      expect((await app(`UPDATE sms_spend_daily SET day = day + 1 WHERE day=$1`)).code).toBe('42501');
      expect((await as(null, `UPDATE sms_spend_daily SET day = day + 1 WHERE day=$1`, [day], { commit: false })).message).toContain('SMS_SPEND_SHAPE');
      expect((await app(`INSERT INTO sms_spend_daily (day, scope, sends) VALUES ('2099-11-30', 'platform', 5)`, [])).code).toBe('42501');
      // the reserve shape, then the release shape, as SmsBudgetService writes them — in one transaction, rolled back
      const c = await admin.connect();
      try {
        await c.query('BEGIN'); await c.query('SET LOCAL ROLE kv_app');
        await c.query(`UPDATE sms_spend_daily SET estimated_paise = estimated_paise + 0, segments = segments + 2, sends = sends + 1, exempt_sends = exempt_sends + 1, updated_at = now() WHERE day=$1`, [day]);
        await c.query(`UPDATE sms_spend_daily SET refused = refused + 1, updated_at = now() WHERE day=$1`, [day]);
        await c.query(`UPDATE sms_spend_daily SET alert_threshold_at = now() WHERE day=$1 AND alert_threshold_at IS NULL`, [day]);
        await c.query(`UPDATE sms_spend_daily SET estimated_paise = GREATEST(0, estimated_paise - 0), segments = GREATEST(0, segments - 2), sends = GREATEST(0, sends - 1), exempt_sends = GREATEST(0, exempt_sends - 1), updated_at = now() WHERE day=$1`, [day]);
        for (const bad of [`UPDATE sms_spend_daily SET refused = refused - 1 WHERE day=$1`,
                           `UPDATE sms_spend_daily SET alert_threshold_at = now() + interval '1 hour' WHERE day=$1`,
                           `UPDATE sms_spend_daily SET alert_threshold_at = NULL WHERE day=$1`]) {
          await c.query('SAVEPOINT s');
          const e = await c.query(bad, [day]).then(() => null, (err) => err);
          expect([bad, e?.code]).toEqual([bad, '23514']);
          expect(e?.message).toContain('SMS_SPEND_SHAPE');
          await c.query('ROLLBACK TO SAVEPOINT s');
        }
        // a "release" of two sends at once, or of more segments than were reserved for nothing, is not the release shape
        await c.query(`UPDATE sms_spend_daily SET segments = segments + 4, sends = sends + 2 WHERE day=$1`, [day]);
        await c.query('SAVEPOINT s');
        const two = await c.query(`UPDATE sms_spend_daily SET sends = sends - 2, segments = segments - 4 WHERE day=$1`, [day]).then(() => null, (err) => err);
        expect(two?.message).toContain('SMS_SPEND_SHAPE');
      } finally { await c.query('ROLLBACK'); c.release(); }
    });

    it('the 0252 money-notice words serve as version 2, approved, naming the lead\'s approval under the founder\'s delegation — the words unchanged', async () => {
      const rows = (await admin.query(
        `SELECT v2.lifecycle l2, v1.lifecycle l1, v2.body_sha256 = v1.body_sha256 same, v2.body = v1.body same_body, v2.reason
           FROM notification_templates t JOIN notification_template_versions v2 ON v2.id = t.serving_version_id
           JOIN notification_template_versions v1 ON v1.template_id = t.id AND v1.version_no = 1
          WHERE v1.reason LIKE 'PC-56 NOTIFY-1b (0252):%'`)).rows;
      expect(rows.length).toBe(24);
      for (const r of rows) {
        expect(r).toMatchObject({ l2: 'approved', l1: 'superseded', same: true, same_body: true });
        expect(r.reason).toContain('approved by the lead under the founder\'s delegation, 2026-12-06');
      }
    });
  });

  // ── the grant table ───────────────────────────────────────────────────────────────────────────────────────────────────────────
  describe('THE GRANT TABLE after 0268 (and 0270: kv_admin keeps the preflight record only; 0272: kv_app names a run batch\'s maker)', () => {
    it('payout_batches / subscriptions / sms_spend_daily / payouts: per role, per privilege, exactly these columns (and no table-wide write)', async () => {
      const cols = async (rel: string, role: string, priv: string) => (await admin.query(
        `SELECT COALESCE(string_agg(a.attname, ',' ORDER BY a.attname), '') c FROM pg_attribute a
          WHERE a.attrelid=$1::regclass AND a.attnum > 0 AND NOT a.attisdropped AND has_column_privilege($2, $1, a.attname, $3)`, [rel, role, priv])).rows[0].c as string;
      const table = async (rel: string, role: string, priv: string) => (await admin.query(`SELECT has_table_privilege($2, $1, $3) v`, [rel, role, priv])).rows[0].v as boolean;
      const WANT: Record<string, Record<string, Record<string, string>>> = {
        payout_batches: {
          kv_app: { INSERT: 'batch_type,checker_threshold_minor,count,cut_off_at,execute_at,id,items_total_minor,prepared_at,prepared_by,status,tenant_id,total_minor',
                    // PC-56 FOLLOW-15 (0272): + prepared_by, prepared_at — the run-batch submit names its maker once (the trigger refuses any other write)
                    // PC-56 FOLLOW-16 (0273): + cut_off_at, execute_at — the run-batch submit sets its payout clock once (the trigger refuses any other write)
                    UPDATE: 'count,cut_off_at,decided_at,decided_by,decision_note,execute_at,items_total_minor,preflight,prepared_at,prepared_by,status,updated_at' },
          kv_relay: { INSERT: '', UPDATE: 'count,executed_at,status,total_minor,updated_at' },
          kv_admin: { INSERT: '', UPDATE: 'preflight,preflight_at,updated_at' },   // FOLLOW-13 (0270, F12-2): approve / return columns revoked
          kv_wallet: { INSERT: '', UPDATE: '' }, kv_readonly: { INSERT: '', UPDATE: '' },
        },
        subscriptions: { kv_relay: { INSERT: '', UPDATE: 'pending_effective_date,pending_plan_id,pending_price_minor,pending_reason,plan_id,price_minor,updated_at' } },
        sms_spend_daily: { kv_app: { INSERT: 'day,scope', UPDATE: 'alert_cap_at,alert_threshold_at,estimated_paise,exempt_sends,refused,segments,sends,updated_at' } },
        payouts: { kv_relay: { UPDATE: 'status,updated_at' },
                   kv_app: { UPDATE: 'auto_attempts,batch_id,failure_code,failure_reason,gateway_payout_id,ledger_txn_id,next_retry_at,priority,status,updated_at' } },
      };
      for (const [rel, roles] of Object.entries(WANT)) for (const [role, privs] of Object.entries(roles)) {
        for (const [priv, want] of Object.entries(privs)) {
          expect([rel, role, priv, await cols(rel, role, priv)]).toEqual([rel, role, priv, want]);
          if (!(rel === 'payouts' && role === 'kv_app' && priv === 'INSERT')) expect([rel, role, priv, await table(rel, role, priv)]).toEqual([rel, role, priv, false]);
        }
        for (const priv of ['DELETE', 'TRUNCATE']) expect([rel, role, priv, await table(rel, role, priv)]).toEqual([rel, role, priv, false]);
        expect([rel, role, await table(rel, role, 'SELECT')]).toEqual([rel, role, true]);
      }
    });
  });

  // ── the whole flow, role by role ──────────────────────────────────────────────────────────────────────────────────────────────
  describe('THE FLOW · request → batch → two people → due → execute → success, failure + reversal, retry → batch close', () => {
    it('every step as the role that runs it in production, and every step still green', async () => {
      const p1 = await newPayout(); const p2 = await newPayout(); const p3 = await newPayout();
      const org = await newPayout({ user: null, bank: bankT });
      const b = await pending();
      // prepare (kv_app): ATTACH the free queue to the maker's pending batch, then pin the items total once
      for (const p of [p1, p2, p3, org]) expect((await as('kv_app', `UPDATE payouts SET batch_id=$2 WHERE id=$1`, [p, b], { tenant: tenantA })).code).toBeNull();
      expect((await as('kv_app', `UPDATE payout_batches SET items_total_minor=$2, count=4, updated_at=now() WHERE id=$1`, [b, (AMOUNT * 4n).toString()], { tenant: tenantA })).code).toBeNull();
      // nothing leaves an unsigned batch
      expect((await as('kv_relay', `UPDATE payouts SET status='processing' WHERE id=$1`, [p1])).code).toBe('23514');
      // the maker cannot sign; the checker does (kv_app, recordDecision's columns)
      expect((await as('kv_app', `UPDATE payout_batches SET status='approved', decided_by=$2, decided_at=now(), preflight='{}'::jsonb, updated_at=now() WHERE id=$1`, [b, maker], { tenant: tenantA })).code).toBe('23514');
      expect((await as('kv_app', `UPDATE payout_batches SET status='approved', decided_by=$2, decided_at=now(), preflight='{}'::jsonb, updated_at=now() WHERE id=$1`, [b, checker], { tenant: tenantA })).code).toBeNull();
      // not before its time
      const early = await as('kv_relay', `UPDATE payouts SET status='processing' WHERE id=$1`, [p1]);
      expect(early.message).toContain('PAYOUT_BATCH_NOT_DUE');
      await testClockMakeBatchDue(admin, b);
      // the claim (kv_relay), then success / failure + reversal in ONE persist (kv_app, the entity's shape) / failure then retry
      for (const p of [p1, p2, p3, org]) expect((await as('kv_relay', `UPDATE payouts SET status='processing', updated_at=now() WHERE id=$1`, [p])).code).toBeNull();
      expect((await as('kv_app', `UPDATE payouts SET status='success', gateway_payout_id='pout_h2_1' WHERE id=$1`, [p1], { tenant: tenantA })).code).toBeNull();
      expect((await as('kv_app', `UPDATE payouts SET status='success', gateway_payout_id='pout_h2_org' WHERE id=$1`, [org], { tenant: tenantA })).code).toBeNull();
      expect((await as('kv_app', `UPDATE payouts SET status='reversed', failure_code='bank_declined', failure_reason='declined' WHERE id=$1`, [p2], { tenant: tenantA })).code).toBeNull();
      expect((await as('kv_app', `UPDATE payouts SET status='failed', failure_code='gateway_timeout' WHERE id=$1`, [p3], { tenant: tenantA })).code).toBeNull();
      // a reversed payout's money is back: it never re-enters the queue
      expect((await as('kv_relay', `UPDATE payouts SET status='queued' WHERE id=$1`, [p2])).message).toContain('PAYOUT_ILLEGAL_TRANSITION');
      // W145 Retry (kv_app, requeueFailed): failed → queued, unbatched
      expect((await as('kv_app', `UPDATE payouts SET status='queued', batch_id=NULL, auto_attempts=auto_attempts+1, next_retry_at=now() + interval '15 minutes', updated_at=now() WHERE id=$1 AND status='failed'`, [p3], { tenant: tenantA })).code).toBeNull();
      expect(await payout(p3)).toMatchObject({ s: 'queued', batch_id: null });
      // the batch close (kv_relay, PayoutBatchRepository.update): approved → executed in one persist
      expect((await as('kv_relay', `UPDATE payout_batches SET total_minor=$2, count=3, status='executed', executed_at=now(), updated_at=now() WHERE id=$1`, [b, (AMOUNT * 2n).toString()])).code).toBeNull();
      expect((await batch(b)).s).toBe('executed');
      // and an executed batch is history
      const after = await as(null, `UPDATE payout_batches SET total_minor = 1 WHERE id=$1`, [b]);
      expect(after.message).toContain('PAYOUT_BATCH_TERMINAL');
      expect([(await payout(p1)).s, (await payout(p2)).s, (await payout(org)).s]).toEqual(['success', 'reversed', 'success']);
    });
  });
});
