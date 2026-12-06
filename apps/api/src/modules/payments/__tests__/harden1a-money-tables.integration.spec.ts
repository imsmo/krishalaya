// modules/payments/__tests__/harden1a-money-tables.integration.spec.ts
// PC-56 HARDEN-1a (migration 0260) — THE MONEY TABLES TRUST NO ONE. Each REVIEW-1 probe (review1/G1_money_core.md P4–P9, R1) is a
// test here, run live against the real schema, with the refusal asserted by its SQLSTATE and its name:
//   • 260.1 the column grants on payouts (P7: kv_relay may no longer touch amount_minor) and the per-role table of what remains;
//   • 260.2 the payout trigger judges OLD and NEW (P4 detach, P5 re-point, P6 queued → success, INSERT straight into processing,
//     P8/P9 temp-table shadowing), and the two batch_id transitions the survey found still work through the REAL services
//     (PayoutApprovalService.prepare attaches, a rejection releases, retryPayout requeues);
//   • 260.3 kv_admin keeps SELECT only (plus the wallet freeze columns); TRUNCATE of money history is refused for every role;
//   • 260.4 a ₹1-verified bank account's details are frozen (R1), even from another tenant's session for a person-level account,
//     and the DPDP erasure path (deleted_at set in the same UPDATE) still runs.
// Arranging runs on the ADMIN (owner) pool; every probe of a role's power runs AS that role (SET LOCAL ROLE) in its own transaction.
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { makeTenant, makeUser } from '../../../../test/helpers/fixtures';
import { markBankVerified } from '../../../../test/helpers/bank-verified';
import { arrangePendingBatch, decideBatch, testClockMakeBatchDue } from '../../../../test/helpers/payout-batch';

import { AppConfig } from '../../../core/config/app-config';
import { PgPoolProvider } from '../../../core/database/pg-pool.provider';
import { ShardRouter } from '../../../core/sharding/shard-router';
import { PgUnitOfWork } from '../../../core/database/unit-of-work.pg';
import { PayoutBatchRepository } from '../repositories/payout-batch.repository';
import { PayoutApprovalService } from '../services/payout-approval.service';
import { OrgWalletReadModel } from '../read-models/org-wallet.read-model';

const APP_URL = process.env.DATABASE_URL;
const ADMIN_URL = process.env.DATABASE_ADMIN_URL;
const run = APP_URL ? describe : describe.skip;

type Outcome = { code: string | null; message: string | null; rows: any[] };

run('PC-56 HARDEN-1a · 0260 · the money tables trust no one (integration, real Postgres)', () => {
  let admin: Pool;
  let pools: PgPoolProvider;
  let approvals: PayoutApprovalService;

  const tenantA = randomUUID(); const tenantB = randomUUID(); const tenantR = randomUUID();
  const seller = randomUUID(); const sellerB = randomUUID(); const sellerR = randomUUID();
  const maker = randomUUID(); const checker = randomUUID();
  const bankV = randomUUID();       // tenant A, ₹1-verified
  const bankU = randomUUID();       // tenant A, no check
  const bankB = randomUUID();       // tenant B (another person), ₹1-verified
  const bankR = randomUUID();       // tenant R, ₹1-verified (the real-service path)
  const AMOUNT = 50000n;
  let settlementPurpose = ''; let royaltyPurpose = '';
  const mine: string[] = [];

  /** One statement AS a role, in its own transaction. commit=false rolls back even on success (a probe that must leave nothing). */
  const as = async (role: string | null, sql: string, params: unknown[] = [], opts: { tenant?: string; commit?: boolean; pre?: string[] } = {}): Promise<Outcome> => {
    const c = await admin.connect();
    try {
      await c.query('BEGIN');
      if (role) await c.query(`SET LOCAL ROLE ${role}`);
      if (opts.tenant) await c.query(`SELECT set_config('app.tenant_id', $1, true)`, [opts.tenant]);
      for (const p of opts.pre ?? []) await c.query(p);
      const r = await c.query(sql, params as any[]);
      await c.query(opts.commit === false ? 'ROLLBACK' : 'COMMIT');
      return { code: null, message: null, rows: r.rows };
    } catch (e: any) {
      await c.query('ROLLBACK').catch(() => undefined);
      return { code: e.code ?? null, message: e.message ?? null, rows: [] };
    } finally { c.release(); }
  };
  const status = async (id: string) => (await admin.query(`SELECT status::text s, batch_id, bank_account_id, amount_minor::text a FROM payouts WHERE id=$1`, [id])).rows[0];

  /** A queued payout, arranged as the owner (no money is reserved — these are trigger and grant probes, not the money flow). */
  const newPayout = async (o: { tenant?: string; user?: string; bank?: string; batch?: string | null; purpose?: string } = {}): Promise<string> => {
    const id = randomUUID();
    await admin.query(
      `INSERT INTO payouts (id, tenant_id, user_id, bank_account_id, purpose_id, amount_minor, currency_code, status, provider_code, idempotency_key, batch_id)
       VALUES ($1,$2,$3,$4,$5,$6,'INR','queued','razorpayx',$7,$8)`,
      [id, o.tenant ?? tenantA, o.user ?? seller, o.bank ?? bankV, o.purpose ?? settlementPurpose, AMOUNT.toString(), `h1a:${id}`, o.batch ?? null]);
    mine.push(id);
    return id;
  };
  /** A batch arranged the way the real path makes one (0268): born pending_approval, its payouts born INTO it (`fill`), then decided
   *  by the checker — never inserted already decided (PAYOUT_BATCH_INSERT_NOT_DRAFT). test/helpers/payout-batch.ts. */
  const newBatch = async (st: 'pending_approval' | 'approved' | 'rejected', executeAt: Date, tenant = tenantA,
    fill?: (batchId: string) => Promise<unknown>): Promise<string> => {
    const id = await arrangePendingBatch(admin, { tenant, maker, executeAt, batchType: `h1a_${randomUUID().slice(0, 8)}`, thresholdMinor: AMOUNT * 10n });
    if (fill) await fill(id);
    if (st !== 'pending_approval') await decideBatch(admin, id, st, checker, st === 'rejected' ? 'rejected by the harden-1a fixture' : null);
    return id;
  };

  beforeAll(async () => {
    admin = new Pool({ connectionString: ADMIN_URL ?? APP_URL });
    await makeTenant(admin, tenantA, 'A'); await makeTenant(admin, tenantB, 'B'); await makeTenant(admin, tenantR, 'R');
    for (const u of [seller, sellerB, sellerR, maker, checker]) await makeUser(admin, u);
    const bank = (id: string, user: string, tenant: string | null, last4: string) => admin.query(
      `INSERT INTO bank_accounts (id, user_id, tenant_id, account_kind, account_last4, ifsc, holder_name, vault_ref) VALUES ($1,$2,$3,'bank',$4,'TEST0000260','Payee',$5)`,
      [id, user, tenant, last4, `fa_${id.slice(0, 8)}`]);
    await bank(bankV, seller, tenantA, '2601'); await markBankVerified(admin, bankV, tenantA);
    await bank(bankU, seller, tenantA, '2602');
    await bank(bankB, sellerB, tenantB, '2603'); await markBankVerified(admin, bankB, tenantB);
    await bank(bankR, sellerR, tenantR, '2604'); await markBankVerified(admin, bankR, tenantR);
    const purpose = async (code: string) => String((await admin.query(`SELECT id FROM lookup_values WHERE type_code='payout_purpose' AND tenant_id IS NULL AND code=$1`, [code])).rows[0].id);
    settlementPurpose = await purpose('settlement'); royaltyPurpose = await purpose('course_royalty');
    await admin.query(
      `INSERT INTO user_tenant_roles (id, user_id, tenant_id, role_id, kyc_status, is_active)
       SELECT gen_random_uuid(), $1, $2, r.id, 'verified', true FROM roles r WHERE r.code='farmer'
       ON CONFLICT (user_id, tenant_id, role_id) DO NOTHING`, [sellerR, tenantR]);

    const config = new AppConfig({ NODE_ENV: 'test', DATABASE_URL: APP_URL, JWT_ACCESS_SECRET: 'itest-secret-itest-secret', AUTH_HASH_PEPPER: 'itest-pepper-itest-pepper-32x!!', SHARD_COUNT: '1' });
    pools = new PgPoolProvider(config);
    const uow = new PgUnitOfWork(pools, new ShardRouter(config));
    approvals = new PayoutApprovalService(uow, new PayoutBatchRepository(pools), new OrgWalletReadModel(pools));
  }, 30000);

  afterAll(async () => {
    // nothing of this suite may be left claimable by another suite's cross-tenant claim. One row at a time: a payout still in a
    // pending_approval batch cannot be cancelled (0114's batch rule) — and is not claimable either, so it may stay.
    for (const id of mine) {
      await admin?.query(`UPDATE payouts SET status='cancelled' WHERE id=$1 AND status='queued'`, [id]).catch(() => undefined);
    }
    await pools?.onModuleDestroy(); await admin?.end();
  });

  // ── 260.1 · the grants ──────────────────────────────────────────────────────────────────────────────────────────────────────
  describe('260.1 · payouts column grants (G1-F2)', () => {
    it('the final UPDATE / INSERT grants on payouts, per role, are exactly the survey\'s — and nobody but the owner may write amount_minor, tenant_id, user_id, bank_account_id, purpose_id, currency_code, created_at or idempotency_key', async () => {
      const cols = async (role: string, priv: string) => (await admin.query(
        `SELECT COALESCE(string_agg(a.attname, ',' ORDER BY a.attname), '') c FROM pg_attribute a
          WHERE a.attrelid='payouts'::regclass AND a.attnum > 0 AND NOT a.attisdropped AND has_column_privilege($1, 'payouts', a.attname, $2)`, [role, priv])).rows[0].c as string;
      const table = async (role: string, priv: string) => (await admin.query(`SELECT has_table_privilege($1, 'payouts', $2) v`, [role, priv])).rows[0].v as boolean;
      expect(await cols('kv_app', 'UPDATE')).toBe('auto_attempts,batch_id,failure_code,failure_reason,gateway_payout_id,ledger_txn_id,next_retry_at,priority,status,updated_at');
      expect(await cols('kv_relay', 'UPDATE')).toBe('status,updated_at');
      expect(await cols('kv_wallet', 'UPDATE')).toBe('');
      expect(await cols('kv_admin', 'UPDATE')).toBe('');
      expect(await cols('kv_readonly', 'UPDATE')).toBe('');
      for (const r of ['kv_app', 'kv_relay', 'kv_wallet', 'kv_admin', 'kv_readonly']) expect([r, await table(r, 'UPDATE')]).toEqual([r, false]);
      // INSERT: the request tier only (every code INSERT is kv_app's); kv_wallet's unused INSERT is gone
      expect(await table('kv_app', 'INSERT')).toBe(true);
      for (const r of ['kv_relay', 'kv_wallet', 'kv_admin', 'kv_readonly']) expect([r, await table(r, 'INSERT')]).toEqual([r, false]);
      // DELETE / TRUNCATE: nobody
      for (const r of ['kv_app', 'kv_relay', 'kv_wallet', 'kv_admin', 'kv_readonly']) {
        expect([r, await table(r, 'DELETE'), await table(r, 'TRUNCATE')]).toEqual([r, false, false]);
      }
      // SELECT is unchanged for every reader
      for (const r of ['kv_app', 'kv_relay', 'kv_wallet', 'kv_admin', 'kv_readonly']) expect([r, await table(r, 'SELECT')]).toEqual([r, true]);
    });

    it('P7 · kv_relay `SET amount_minor = 1` on a queued payout → 42501; so does kv_app; the amount is unchanged', async () => {
      const p = await newPayout();
      expect((await as('kv_relay', `UPDATE payouts SET amount_minor = 1 WHERE id=$1`, [p])).code).toBe('42501');
      expect((await as('kv_app', `UPDATE payouts SET amount_minor = 1 WHERE id=$1`, [p], { tenant: tenantA })).code).toBe('42501');
      for (const col of ['bank_account_id', 'batch_id', 'purpose_id', 'tenant_id', 'user_id', 'idempotency_key']) {
        const v = col === 'idempotency_key' ? `'x-${randomUUID()}'` : col === 'batch_id' ? 'NULL' : 'id';
        expect([col, (await as('kv_relay', `UPDATE payouts SET ${col} = ${v} WHERE id=$1`, [p])).code]).toEqual([col, '42501']);
      }
      expect((await status(p)).a).toBe(AMOUNT.toString());
      // and the owner, who still holds the grant, is stopped by the trigger instead
      const o = await as(null, `UPDATE payouts SET amount_minor = 1 WHERE id=$1`, [p]);
      expect(o.code).toBe('23514');
      expect(o.message).toContain('PAYOUT_IMMUTABLE_FIELD');
    });

    it('the claim role keeps exactly what the claim needs: kv_relay moves a verified, unbatched payout queued → processing', async () => {
      const p = await newPayout();
      expect((await as('kv_relay', `UPDATE payouts SET status='processing', updated_at=now() WHERE id=$1`, [p])).code).toBeNull();
      expect((await status(p)).s).toBe('processing');
      await admin.query(`UPDATE payouts SET status='failed', failure_code='harden1a_fixture' WHERE id=$1`, [p]);
    });
  });

  // ── 260.2 · the trigger judges OLD and NEW ─────────────────────────────────────────────────────────────────────────────────
  describe('260.2 · the payout gate judges OLD and NEW (G1-F1, F3, F4)', () => {
    it('P4 · detaching a payout from an UNAPPROVED batch while moving it to processing → 23514 PAYOUT_IMMUTABLE_FIELD (kv_relay, kv_app and the owner)', async () => {
      const b = await newBatch('pending_approval', new Date(Date.now() + 3600_000));
      const p = await newPayout({ batch: b });
      const relay = await as('kv_relay', `UPDATE payouts SET status='processing' WHERE id=$1`, [p]);
      expect(relay.code).toBe('23514');   // the batch rule (unchanged)
      for (const role of ['kv_app', null]) {
        const r = await as(role, `UPDATE payouts SET status='processing', batch_id=NULL WHERE id=$1`, [p], { tenant: tenantA });
        expect([role, r.code]).toEqual([role, '23514']);
        expect(r.message).toContain('PAYOUT_IMMUTABLE_FIELD');
      }
      // detaching alone (staying queued) from a batch that was NOT rejected is refused too
      const alone = await as('kv_app', `UPDATE payouts SET batch_id=NULL WHERE id=$1`, [p], { tenant: tenantA });
      expect(alone.code).toBe('23514');
      expect(alone.message).toContain('PAYOUT_IMMUTABLE_FIELD');
      expect(await status(p)).toMatchObject({ s: 'queued', batch_id: b });
    });

    it('P5 · re-pointing an unverified payout to ANOTHER tenant\'s verified account while moving it → 42501 for kv_relay (no grant) and 23514 PAYOUT_IMMUTABLE_FIELD for the owner', async () => {
      const p = await newPayout({ bank: bankU });
      expect((await as('kv_relay', `UPDATE payouts SET status='processing', bank_account_id=$2 WHERE id=$1`, [p, bankB])).code).toBe('42501');
      const o = await as(null, `UPDATE payouts SET status='processing', bank_account_id=$2 WHERE id=$1`, [p, bankB]);
      expect(o.code).toBe('23514');
      expect(o.message).toContain('PAYOUT_IMMUTABLE_FIELD');
      // re-pointing alone, even to the payee's OWN verified account, is refused too: a queued payout's destination is what it is
      const own = await as(null, `UPDATE payouts SET bank_account_id=$2 WHERE id=$1`, [p, bankV]);
      expect(own.code).toBe('23514');
      expect(await status(p)).toMatchObject({ s: 'queued', bank_account_id: bankU });
    });

    it('P6 · queued → success in ONE statement to an unverified destination → 23514 PAYOUT_DESTINATION_NOT_VERIFIED; queued → failed and → cancelled never need the destination', async () => {
      const p = await newPayout({ bank: bankU });
      for (const to of ['success', 'reversed', 'processing']) {
        const r = await as('kv_relay', `UPDATE payouts SET status='${to}' WHERE id=$1`, [p]);
        expect([to, r.code]).toEqual([to, '23514']);
        expect(r.message).toContain('PAYOUT_DESTINATION_NOT_VERIFIED');
      }
      expect((await as('kv_app', `UPDATE payouts SET status='failed', failure_code='bank_account_not_verified' WHERE id=$1`, [p], { tenant: tenantA, commit: false })).code).toBeNull();
      expect((await as('kv_relay', `UPDATE payouts SET status='cancelled' WHERE id=$1`, [p])).code).toBeNull();
    });

    it('the not-due rule holds on every paying exit: queued → success from an approved batch before its execute_at → 23514 PAYOUT_BATCH_NOT_DUE', async () => {
      let p = '';
      const b = await newBatch('approved', new Date(Date.now() + 3600_000), tenantA, async (id) => { p = await newPayout({ batch: id }); });
      for (const to of ['success', 'processing']) {
        const r = await as('kv_relay', `UPDATE payouts SET status='${to}' WHERE id=$1`, [p]);
        expect([to, r.code]).toEqual([to, '23514']);
        expect(r.message).toContain('PAYOUT_BATCH_NOT_DUE');
      }
      await testClockMakeBatchDue(admin, b);   // the hour passing (0268 refuses moving execute_at earlier for every role)
      expect((await as('kv_relay', `UPDATE payouts SET status='processing' WHERE id=$1`, [p], { commit: false })).code).toBeNull();
      await admin.query(`UPDATE payouts SET status='cancelled' WHERE id=$1`, [p]);
    });

    it('a payout is born queued: INSERT straight into processing (or success) → 23514 PAYOUT_INSERT_NOT_QUEUED, for kv_app and the owner', async () => {
      for (const [role, st] of [['kv_app', 'processing'], [null, 'processing'], [null, 'success']] as const) {
        const id = randomUUID();
        const r = await as(role,
          `INSERT INTO payouts (id, tenant_id, user_id, bank_account_id, purpose_id, amount_minor, currency_code, status, provider_code, idempotency_key)
           VALUES ($1,$2,$3,$4,$5,$6,'INR','${st}','razorpayx',$7)`,
          [id, tenantA, seller, bankV, settlementPurpose, AMOUNT.toString(), `h1a-ins:${id}`], { tenant: tenantA });
        expect([role, st, r.code]).toEqual([role, st, '23514']);
        expect(r.message).toContain('PAYOUT_INSERT_NOT_QUEUED');
        expect((await admin.query(`SELECT count(*)::int n FROM payouts WHERE id=$1`, [id])).rows[0].n).toBe(0);
      }
    });

    it('P8 / P9 · a TEMP payout_batches saying "approved", or a TEMP lookup_values without rides_batch, no longer shadows the real table (search_path pinned)', async () => {
      const b = await newBatch('pending_approval', new Date(Date.now() + 3600_000));
      const p = await newPayout({ batch: b });
      const p8 = await as('kv_relay', `UPDATE payouts SET status='processing' WHERE id=$1`, [p], {
        pre: [`CREATE TEMP TABLE payout_batches (id uuid, status text, execute_at timestamptz) ON COMMIT DROP`,
              `INSERT INTO pg_temp.payout_batches VALUES ('${b}', 'approved', NULL)`] });
      expect(p8.code).toBe('23514');
      expect(p8.message).toContain('money may only leave an approved batch');
      const r = await newPayout({ purpose: royaltyPurpose });
      const p9 = await as('kv_relay', `UPDATE payouts SET status='processing' WHERE id=$1`, [r], {
        pre: [`CREATE TEMP TABLE lookup_values (id uuid, meta jsonb) ON COMMIT DROP`,
              `INSERT INTO pg_temp.lookup_values VALUES ('${royaltyPurpose}', '{}'::jsonb)`] });
      expect(p9.code).toBe('23514');
      expect(p9.message).toContain('rides the batch');
      expect([(await status(p)).s, (await status(r)).s]).toEqual(['queued', 'queued']);
    });

    it('batch_id may change only by the survey\'s two transitions: ATTACH to an approved batch → 23514; RELEASE from a batch that was not rejected → 23514', async () => {
      const approved = await newBatch('approved', new Date(Date.now() + 3600_000));
      const p = await newPayout();
      const attach = await as('kv_app', `UPDATE payouts SET batch_id=$2 WHERE id=$1`, [p, approved], { tenant: tenantA });
      expect(attach.code).toBe('23514');
      expect(attach.message).toContain('PAYOUT_IMMUTABLE_FIELD');
      const pending = await newBatch('pending_approval', new Date(Date.now() + 3600_000));
      expect((await as('kv_app', `UPDATE payouts SET batch_id=$2 WHERE id=$1`, [p, pending], { tenant: tenantA })).code).toBeNull();
      // re-pointing between two batches is neither transition
      const other = await newBatch('pending_approval', new Date(Date.now() + 3600_000));
      expect((await as('kv_app', `UPDATE payouts SET batch_id=$2 WHERE id=$1`, [p, other], { tenant: tenantA })).code).toBe('23514');
      // attaching while LEAVING queued is not the attach transition
      const q = await newPayout();
      expect((await as(null, `UPDATE payouts SET batch_id=$2, status='cancelled' WHERE id=$1`, [q, pending])).code).toBe('23514');
      let r = '';
      await newBatch('rejected', new Date(Date.now() + 3600_000), tenantA, async (id) => { r = await newPayout({ batch: id }); });
      expect((await as('kv_app', `UPDATE payouts SET batch_id=NULL WHERE id=$1`, [r], { tenant: tenantA })).code).toBeNull();
      expect((await status(r)).batch_id).toBeNull();
    });

    it('the REAL services still work: prepare ATTACHES (kv_app), a rejection RELEASES, retryPayout REQUEUES a failed payout out of its batch', async () => {
      const p = await newPayout({ tenant: tenantR, user: sellerR, bank: bankR });
      const t0 = new Date();
      const prep = await approvals.prepare(tenantR, maker, { batchType: `h1a_r_${randomUUID().slice(0, 6)}`, executeAt: new Date(t0.getTime() + 3 * 3600_000) } as any, t0);
      expect(prep.claimed).toBe(1);
      expect((await status(p)).batch_id).toBe(prep.batchId);
      const d = await approvals.decide(tenantR, checker, prep.batchId, { decision: 'rejected', note: 'HARDEN-1a: the release path, proven live' } as any, t0);
      expect(d).toMatchObject({ status: 'rejected', releasedClaims: 1 });
      expect(await status(p)).toMatchObject({ s: 'queued', batch_id: null });

      // a failed payout inside a batch → W145 Retry → queued, batch_id cleared, backoff recorded (requeueFailed, kv_app)
      let f = '';
      await newBatch('approved', new Date(Date.now() - 60_000), tenantR, async (id) => { f = await newPayout({ tenant: tenantR, user: sellerR, bank: bankR, batch: id }); });
      await admin.query(`UPDATE payouts SET status='processing' WHERE id=$1`, [f]);
      await admin.query(`UPDATE payouts SET status='failed', failure_code='gateway_timeout' WHERE id=$1`, [f]);
      const retried = await approvals.retryPayout(tenantR, checker, f);
      expect(retried.plan.kind).toBe('retry_at');
      const row = (await admin.query(`SELECT status::text s, batch_id, auto_attempts, next_retry_at FROM payouts WHERE id=$1`, [f])).rows[0];
      expect(row).toMatchObject({ s: 'queued', batch_id: null, auto_attempts: 1 });
      expect(row.next_retry_at).not.toBeNull();
    });

    it('the gate is BEFORE UPDATE on every column (not only OF status), BEFORE INSERT is bound, and the function pins search_path = public, pg_temp', async () => {
      const t = (await admin.query(
        `SELECT t.tgname, t.tgtype, cardinality(t.tgattr::int2[]) AS ncols, p.proname, p.proconfig
           FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid
          WHERE t.tgrelid='payouts'::regclass AND t.tgname IN ('trg_payout_batch_approved','trg_payout_insert_queued') ORDER BY 1`)).rows;
      expect(t).toEqual([
        { tgname: 'trg_payout_batch_approved', tgtype: 19, ncols: 0, proname: 'assert_payout_batch_approved', proconfig: ['search_path=public, pg_temp'] },
        { tgname: 'trg_payout_insert_queued', tgtype: 7, ncols: 0, proname: 'assert_payout_insert_queued', proconfig: ['search_path=public, pg_temp'] },
      ]);
    });
  });

  // ── 260.3 · kv_admin out of the ledger; no TRUNCATE of money history ──────────────────────────────────────────────────────
  describe('260.3 · kv_admin keeps SELECT; TRUNCATE of money history is refused (G1-F6)', () => {
    it('kv_admin `TRUNCATE ledger_entries` → 42501 (no privilege); the owner\'s TRUNCATE is refused by the statement trigger — parent, a partition, ledger_transactions, payouts', async () => {
      for (const t of ['ledger_entries', 'ledger_transactions', 'payouts', 'wallet_accounts']) {
        expect([t, (await as('kv_admin', `TRUNCATE ${t}`)).code]).toEqual([t, '42501']);
      }
      const part = String((await admin.query(`SELECT c.relname FROM pg_inherits i JOIN pg_class c ON c.oid=i.inhrelid WHERE i.inhparent='ledger_entries'::regclass ORDER BY 1 LIMIT 1`)).rows[0].relname);
      for (const t of ['ledger_entries', part, 'ledger_transactions', 'payouts']) {
        const r = await as(null, `TRUNCATE ${t} CASCADE`, [], { commit: false });
        expect([t, r.code]).toEqual([t, '42501']);
        expect(r.message).toContain('MONEY_HISTORY_NO_TRUNCATE');
      }
      expect(Number((await admin.query(`SELECT count(*) n FROM payouts WHERE id = ANY($1::uuid[])`, [mine])).rows[0].n)).toBe(mine.length);
    });

    it('kv_admin `UPDATE wallet_accounts` of a balance → 42501, INSERT / DELETE on the ledger → 42501; the freeze columns (RecordFreeze, the one admin writer) still update; SELECT still works on all four', async () => {
      expect((await as('kv_admin', `UPDATE wallet_accounts SET cached_balance_minor = cached_balance_minor + 1`, [], { commit: false })).code).toBe('42501');
      expect((await as('kv_admin', `UPDATE ledger_transactions SET description = 'x'`, [], { commit: false })).code).toBe('42501');
      expect((await as('kv_admin', `DELETE FROM ledger_entries`, [], { commit: false })).code).toBe('42501');
      expect((await as('kv_admin', `DELETE FROM wallet_accounts`, [], { commit: false })).code).toBe('42501');
      expect((await as('kv_admin', `INSERT INTO ledger_transactions (id) VALUES (gen_random_uuid())`, [], { commit: false })).code).toBe('42501');
      expect((await as('kv_admin', `UPDATE payouts SET status='cancelled' WHERE false`, [], { commit: false })).code).toBe('42501');
      expect((await as('kv_admin', `UPDATE wallet_accounts SET is_frozen = is_frozen, freeze_reason = freeze_reason, updated_by = updated_by, updated_at = now() WHERE false`, [], { commit: false })).code).toBeNull();
      for (const t of ['ledger_entries', 'ledger_transactions', 'wallet_accounts', 'payouts']) {
        expect([t, (await as('kv_admin', `SELECT count(*) FROM ${t}`, [], { commit: false })).code]).toEqual([t, null]);
      }
    });

    it('every ledger_entries partition carries the narrowed kv_admin ACL and its own TRUNCATE refusal, and a partition created now inherits the narrowed set', async () => {
      const parts = (await admin.query(
        `SELECT c.relname,
                has_table_privilege('kv_admin', c.oid, 'SELECT') sel,
                has_table_privilege('kv_admin', c.oid, 'INSERT') OR has_table_privilege('kv_admin', c.oid, 'UPDATE')
                  OR has_table_privilege('kv_admin', c.oid, 'DELETE') OR has_table_privilege('kv_admin', c.oid, 'TRUNCATE') wr,
                EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgrelid = c.oid AND t.tgname = c.relname || '_no_truncate') trg
           FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid WHERE i.inhparent='ledger_entries'::regclass`)).rows;
      expect(parts.length).toBeGreaterThan(0);
      for (const p of parts) expect(p).toMatchObject({ relname: p.relname, sel: true, wr: false, trg: true });
      // a fresh partition through 0077/0078's own procedure (the one ensure_partitions calls) — rolled back
      const c = await admin.connect();
      try {
        await c.query('BEGIN');
        await c.query(`CREATE TABLE ledger_entries_h1a_probe PARTITION OF ledger_entries FOR VALUES FROM ('2099-01-01') TO ('2099-02-01')`);
        await c.query(`CALL sync_partition_privileges('ledger_entries', 'ledger_entries_h1a_probe')`);
        const acl = (await c.query(`SELECT has_table_privilege('kv_admin','ledger_entries_h1a_probe','SELECT') sel,
                                           has_table_privilege('kv_admin','ledger_entries_h1a_probe','TRUNCATE') tr,
                                           has_table_privilege('kv_admin','ledger_entries_h1a_probe','INSERT') ins`)).rows[0];
        expect(acl).toEqual({ sel: true, tr: false, ins: false });
      } finally { await c.query('ROLLBACK'); c.release(); }
    });

    it('kv_admin lost TRUNCATE on payout_batches and bank_accounts; its payout_batches UPDATE is the preflight record only — column-level since 0268, narrowed by 0270', async () => {
      const v = (await admin.query(`SELECT has_table_privilege('kv_admin','payout_batches','TRUNCATE') pb, has_table_privilege('kv_admin','bank_accounts','TRUNCATE') ba,
                                           has_table_privilege('kv_admin','payout_batches','UPDATE') pbu,
                                           has_column_privilege('kv_admin','payout_batches','preflight','UPDATE')
                                             AND has_column_privilege('kv_admin','payout_batches','preflight_at','UPDATE')
                                             AND has_column_privilege('kv_admin','payout_batches','updated_at','UPDATE') cols,
                                           has_column_privilege('kv_admin','payout_batches','approved_by_admin_id','UPDATE')
                                             OR has_column_privilege('kv_admin','payout_batches','return_reason','UPDATE')
                                             OR has_column_privilege('kv_admin','payout_batches','status','UPDATE') writerless`)).rows[0];
      // HARDEN-2 (0268): the table-wide UPDATE became exactly the approve / return / preflight columns; FOLLOW-13 (0270, F12-2): the
      // approve / return columns had no writer after FOLLOW-12 and are revoked (harden2-payout-gate's grant table pins the exact set)
      expect(v).toEqual({ pb: false, ba: false, pbu: false, cols: true, writerless: false });
    });
  });

  // ── 260.4 · the ₹1 verification is bound to the details it checked ─────────────────────────────────────────────────────────
  describe('260.4 · a verified account\'s details are frozen (G1-F5, F13)', () => {
    it('R1 · kv_app changing vault_ref / ifsc / account_last4 / holder_name on a ₹1-verified account → 23514 BANK_ACCOUNT_DETAILS_FROZEN; the destination still reads verified with its OLD details', async () => {
      for (const [col, v] of [['vault_ref', `'fa_attacker'`], ['ifsc', `'EVIL0000001'`], ['account_last4', `'9999'`], ['holder_name', `'Someone Else'`], ['user_id', `'${sellerB}'`]]) {
        const r = await as('kv_app', `UPDATE bank_accounts SET ${col} = ${v} WHERE id=$1`, [bankV], { tenant: tenantA });
        expect([col, r.code]).toEqual([col, '23514']);
        expect(r.message).toContain('BANK_ACCOUNT_DETAILS_FROZEN');
      }
      expect((await admin.query(`SELECT vault_ref, account_last4, kv_payout_destination_verified(id) ok FROM bank_accounts WHERE id=$1`, [bankV])).rows[0])
        .toEqual({ vault_ref: `fa_${bankV.slice(0, 8)}`, account_last4: '2601', ok: true });
      // the owner is held to it too
      expect((await as(null, `UPDATE bank_accounts SET vault_ref='fa_owner' WHERE id=$1`, [bankV])).code).toBe('23514');
      // what is NOT frozen: is_primary (unsetPrimary), and an account that never had a check
      expect((await as('kv_app', `UPDATE bank_accounts SET is_primary=false WHERE id=$1`, [bankV], { tenant: tenantA, commit: false })).code).toBeNull();
      expect((await as('kv_app', `UPDATE bank_accounts SET vault_ref='fa_fixed_typo' WHERE id=$1`, [bankU], { tenant: tenantA, commit: false })).code).toBeNull();
    });

    it('F13 · a PERSON-LEVEL (tenant_id NULL) verified account cannot be re-pointed from ANOTHER tenant\'s session, though RLS still lets that session see it', async () => {
      const id = randomUUID();
      await admin.query(`INSERT INTO bank_accounts (id, user_id, tenant_id, account_kind, account_last4, ifsc, holder_name, vault_ref) VALUES ($1,$2,NULL,'bank','2605','TEST0000260','Payee','fa_person')`, [id, seller]);
      await markBankVerified(admin, id, tenantA);
      const r = await as('kv_app', `UPDATE bank_accounts SET vault_ref='fa_other_tenant' WHERE id=$1 RETURNING id`, [id], { tenant: tenantB });
      expect(r.code).toBe('23514');
      expect(r.message).toContain('BANK_ACCOUNT_DETAILS_FROZEN');
      expect((await admin.query(`SELECT vault_ref FROM bank_accounts WHERE id=$1`, [id])).rows[0].vault_ref).toBe('fa_person');
    });

    it('a completed check freezes the account even after its result is cleared (the row keeps penny_validation_id); clearing is still never blocked', async () => {
      const id = randomUUID();
      // a PERSON-LEVEL account checked under tenant A; tenant B's session cannot see A's check row (RLS), so only the account's own
      // memory of the check (penny_validation_id) can hold the freeze there
      await admin.query(`INSERT INTO bank_accounts (id, user_id, tenant_id, account_kind, account_last4, ifsc, holder_name, vault_ref) VALUES ($1,$2,NULL,'bank','2606','TEST0000260','Payee','fa_mm')`, [id, seller]);
      const v = await markBankVerified(admin, id, tenantA);
      expect((await as('kv_app', `UPDATE bank_accounts SET penny_verified_at=NULL, penny_name_result=NULL WHERE id=$1`, [id], { tenant: tenantA })).code).toBeNull();
      expect((await admin.query(`SELECT penny_validation_id FROM bank_accounts WHERE id=$1`, [id])).rows[0].penny_validation_id).toBe(v);
      expect((await as('kv_app', `SELECT count(*)::int n FROM bank_account_validations WHERE bank_account_id=$1`, [id], { tenant: tenantB, commit: false })).rows[0].n).toBe(0);
      const r = await as('kv_app', `UPDATE bank_accounts SET ifsc='TEST0000999' WHERE id=$1`, [id], { tenant: tenantB });
      expect(r.code).toBe('23514');
      expect(r.message).toContain('BANK_ACCOUNT_DETAILS_FROZEN');
      expect((await as('kv_app', `UPDATE bank_accounts SET ifsc='TEST0000999' WHERE id=$1`, [id], { tenant: tenantA })).code).toBe('23514');
    });

    it('the DPDP erasure path is allowed by name (deleted_at set in the SAME UPDATE); an erased verified account cannot be un-erased', async () => {
      const id = randomUUID();
      await admin.query(`INSERT INTO bank_accounts (id, user_id, tenant_id, account_kind, account_last4, ifsc, holder_name, vault_ref) VALUES ($1,$2,$3,'bank','2607','TEST0000260','Payee','fa_er')`, [id, seller, tenantA]);
      await markBankVerified(admin, id, tenantA);
      // 0245/0256's statement, verbatim in shape (it runs inside the SECURITY DEFINER executor, as the owner)
      const er = await as(null, `UPDATE bank_accounts SET vault_ref = 'erased:' || id::text, upi_id = NULL, account_last4 = NULL, ifsc = NULL, holder_name = NULL,
                                        is_primary = false, deleted_at = coalesce(deleted_at, now()) WHERE id=$1`, [id]);
      expect(er.code).toBeNull();
      expect((await admin.query(`SELECT vault_ref, kv_payout_destination_verified(id) ok FROM bank_accounts WHERE id=$1`, [id])).rows[0]).toEqual({ vault_ref: `erased:${id}`, ok: false });
      const back = await as(null, `UPDATE bank_accounts SET deleted_at = NULL WHERE id=$1`, [id]);
      expect(back.code).toBe('23514');
      expect(back.message).toContain('BANK_ACCOUNT_DETAILS_FROZEN');
    });
  });
});
