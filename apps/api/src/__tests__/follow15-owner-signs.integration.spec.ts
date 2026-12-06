// src/__tests__/follow15-owner-signs.integration.spec.ts · PC-56 FOLLOW-15 — THE MONEY'S OWNER SIGNS; THE PLATFORM ONLY COUNTS; THE OWNER-RUN
// BACKFILL (integration: the real app over HTTP, the real chain 0001–0272 + seeds, kv_app / kv_admin roles, the real script).
//
// Every flag as seeded (OFF); `run_batch_approval` is switched on ONLY for this spec's first tenant (rules.tenant_ids) and the nightly /
// cycles flags only around the backfill cases — all restored after.
//   R-1  a co-op run batch: submit as A → pending_approval (A the maker, audited, idempotent on the key); approve as A → SAME_PERSON;
//        approve as B → approved (audited). OFF for the tenant → RUN_BATCH_APPROVAL_OFF, the batch unchanged. A stranger, and a LENDER's person
//        (a financial-partner member, not a member of the tenant), are refused as maker AND as checker (the lender rule). Under kv_app the
//        trigger refuses a bare move, a stranger maker, a non-run batch and a non-member checker by name.
//   R-2  kv_admin reads platform_payout_batch_summary() — aggregates — and still sees NO payout_batches row without a tenant context; the
//        function's declared result has no payee / bank / user / note column; kv_app may not execute it.
//   R-3  db/scripts/backfill-settlement-statements.js, run for real: the dry run lists the backlog; --apply with the nightly flag OFF is
//        refused (exit 3, nothing written); ON, statements are made per IST day, oldest first; a re-run makes none; a cycle-owned tenant is
//        skipped.
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { Pool } from 'pg';
import { bootstrapE2EApp, mintToken, authHeaders } from '../../test/e2e/bootstrap';
import { makeTenant, makeUser } from '../../test/helpers/fixtures';
import { markBankVerified } from '../../test/helpers/bank-verified';
import { AppConfig } from '../core/config/app-config';
import { PgPoolProvider } from '../core/database/pg-pool.provider';
import { ShardRouter } from '../core/sharding/shard-router';
import { PgUnitOfWork } from '../core/database/unit-of-work.pg';
import { LedgerRepository } from '../core/wallet/ledger.repository';
import { InProcessWalletClient } from '../core/wallet/wallet.client.inprocess';
import { platform, PlatformAccount } from '../core/wallet/account-codes';

const APP_URL = process.env.DATABASE_URL;
const ADMIN_URL = process.env.DATABASE_ADMIN_URL;
const run = APP_URL && ADMIN_URL ? describe : describe.skip;
const REPO = resolve(__dirname, '../../../..');
const FLAGS = ['online_payments', 'run_batch_approval', 'settlement_statements_nightly', 'settlement_cycles'];
const PERMS = ['payout.prepare', 'payout.approve'];

run('PC-56 FOLLOW-15 · the money\'s owner signs; the platform only counts; the owner-run backfill (integration)', () => {
  let app: INestApplication; let admin: Pool; let pools: PgPoolProvider;
  let flagsBefore: Array<{ key: string; is_enabled: boolean; rollout_pct: number; rules: unknown }> = [];
  const T1 = randomUUID(); const T2 = randomUUID();
  const U: Record<string, string> = {};
  const B: Record<string, string> = {};
  const P: string[] = [];

  const tok = (who: string, tenant = T1) => authHeaders(mintToken(app, { userId: U[who], tenantId: tenant, perms: PERMS, roles: ['tenant_admin'] }), tenant);
  // PC-56 FOLLOW-16 F15-1: the submit names its execution instant, like a prepared batch (cut-off = the tenant setting, default 30 min)
  const EXEC = new Date(Date.now() + 3 * 3600_000).toISOString();
  const CUT = new Date(Date.parse(EXEC) - 30 * 60_000).toISOString();
  const submit = (who: string, batch: string, key: string | null = randomUUID(), tenant = T1) => {
    const r = request(app.getHttpServer()).post(`/v1/payouts/batches/${batch}/submit`).set(tok(who, tenant));
    return key === null ? r.send({ executeAt: EXEC }) : r.set('Idempotency-Key', key).send({ executeAt: EXEC });
  };
  /** FOLLOW-16 (0273): the clock a direct submit must also write, so each probe below is refused for ITS reason only. */
  const CLOCK = `cut_off_at = now() + interval '1 hour', execute_at = now() + interval '2 hours'`;
  const decide = (who: string, batch: string, decision: 'approved' | 'rejected', note?: string) =>
    request(app.getHttpServer()).post(`/v1/payouts/batches/${batch}/decision`).set(tok(who)).send(note ? { decision, note } : { decision });
  const batchRow = async (id: string) => (await admin.query(
    `SELECT status, prepared_by, prepared_at IS NOT NULL AS prepared, decided_by, items_total_minor::text AS items FROM payout_batches WHERE id = $1`, [id])).rows[0];
  const audits = async (action: string, entity: string) => (await admin.query(
    `SELECT actor_user_id, new_value FROM audit_log WHERE action = $1 AND entity_id = $2 ORDER BY created_at`, [action, entity])).rows;
  const member = (user: string, tenant: string, role: string, kyc = 'none') => admin.query(
    `INSERT INTO user_tenant_roles (id, user_id, tenant_id, role_id, kyc_status, is_active)
     SELECT gen_random_uuid(), $1, $2, r.id, $4, true FROM roles r WHERE r.code = $3 ON CONFLICT (user_id, tenant_id, role_id) DO NOTHING`, [user, tenant, role, kyc]);
  const openBatch = async (tenant: string, batchType: string) => {
    const id = randomUUID();
    await admin.query(`INSERT INTO payout_batches (id, tenant_id, batch_type, total_minor, count, status) VALUES ($1, $2, $3, 0, 0, 'open')`, [id, tenant, batchType]);
    return id;
  };
  const payoutInto = async (tenant: string, batch: string, user: string, bank: string, purpose: string, amount: number) => {
    const id = randomUUID();
    await admin.query(
      `INSERT INTO payouts (id, tenant_id, user_id, bank_account_id, purpose_id, reference_type, reference_id, amount_minor, currency_code, status,
                            provider_code, idempotency_key, batch_id)
       VALUES ($1, $2, $3, $4, (SELECT id FROM lookup_values WHERE type_code = 'payout_purpose' AND code = $5 AND tenant_id IS NULL LIMIT 1),
               'follow15_fixture', $1, $6, 'INR', 'queued', 'razorpayx', $7, $8)`,
      [id, tenant, user, bank, purpose, amount, `f15:${id}`, batch]);
    P.push(id);
    return id;
  };
  /** One statement as a role, in a transaction that is always rolled back. */
  const asRole = async (role: 'kv_app' | 'kv_admin', tenant: string | null, sql: string, params: unknown[] = [], user: string | null = null) => {
    const c = await admin.connect();
    try {
      await c.query('BEGIN'); await c.query(`SET LOCAL ROLE ${role}`);
      if (tenant) await c.query(`SELECT set_config('app.tenant_id', $1, true)`, [tenant]);
      if (user) await c.query(`SELECT set_config('app.user_id', $1, true)`, [user]);
      const r = await c.query(sql, params);
      return { rows: r.rows, rowCount: r.rowCount, code: null as string | null, message: null as string | null };
    } catch (e: unknown) {
      const err = e as { code?: string; message?: string };
      return { rows: [], rowCount: 0, code: err.code ?? null, message: err.message ?? null };
    } finally { await c.query('ROLLBACK').catch(() => undefined); c.release(); }
  };

  beforeAll(async () => {
    admin = new Pool({ connectionString: ADMIN_URL });
    flagsBefore = (await admin.query(`SELECT key, is_enabled, rollout_pct, rules FROM feature_flags WHERE key = ANY($1::text[]) ORDER BY key`, [FLAGS])).rows;
    await makeTenant(admin, T1, 'F15 owner signs'); await makeTenant(admin, T2, 'F15 flag off');
    for (const k of ['A', 'B', 'C', 'stranger', 'lender', 'payee']) U[k] = await makeUser(admin, randomUUID());
    await member(U.A, T1, 'tenant_admin'); await member(U.B, T1, 'tenant_admin'); await member(U.C, T2, 'tenant_admin');
    await member(U.payee, T1, 'farmer', 'verified');
    // THE LENDER: a person of a financial partner (a bank) — a partner-realm membership, no seat in T1
    const partner = randomUUID();
    await admin.query(`INSERT INTO financial_partners (id, code, default_name, partner_kind) VALUES ($1, $2, 'F15 lender bank', 'bank')`,
      [partner, `f15_${partner.replace(/-/g, '').slice(0, 10)}`]);
    await admin.query(`INSERT INTO partner_memberships (user_id, partner_id, role_id, is_active) SELECT $1, $2, r.id, true FROM roles r WHERE r.code = 'partner_checker'`, [U.lender, partner]);
    const bank = randomUUID();
    await admin.query(`INSERT INTO bank_accounts (id, user_id, tenant_id, account_kind, vault_ref) VALUES ($1, $2, $3, 'upi', 'f15_payee')`, [bank, U.payee, T1]);
    await markBankVerified(admin, bank, T1);

    B.coop = await openBatch(T1, 'coop_dividend');
    await payoutInto(T1, B.coop, U.payee, bank, 'dividend', 6000); await payoutInto(T1, B.coop, U.payee, bank, 'dividend', 4000);
    B.loan = await openBatch(T1, 'loan_disbursement');
    await payoutInto(T1, B.loan, U.payee, bank, 'loan_disbursal', 7000);
    B.settlement = await openBatch(T1, 'settlement_run');
    B.probe = await openBatch(T1, 'coop_patronage_bonus');
    B.off = await openBatch(T2, 'coop_dividend');

    // the organisation's own main balance — the decision's pre-flight (funds_available) reads it
    const cfg = new AppConfig({ NODE_ENV: 'test', DATABASE_URL: APP_URL, JWT_ACCESS_SECRET: randomUUID() + randomUUID(), AUTH_HASH_PEPPER: randomUUID() + randomUUID(), SHARD_COUNT: '1' });
    pools = new PgPoolProvider(cfg);
    const uow = new PgUnitOfWork(pools, new ShardRouter(cfg));
    const wallet = new InProcessWalletClient(new LedgerRepository());
    await uow.run(T1, async (tx) => {
      await wallet.post(tx, { tenantId: T1, txnType: 'order_payment', idempotencyKey: `f15-fund:${randomUUID()}`,
        legs: [{ account: { kind: 'tenant', tenantId: T1, accountCode: 'main', currencyCode: 'INR' }, amountMinor: 100000n }, { account: platform(PlatformAccount.Gateway), amountMinor: -100000n }] });
    }, { userId: 'system' });

    // the payouts desk is behind online_payments; run_batch_approval ON for T1 ONLY (T2 reads OFF) — both set before the app reads them
    await admin.query(`UPDATE feature_flags SET is_enabled = true, rollout_pct = 100, rules = '{}'::jsonb WHERE key = 'online_payments'`);
    await admin.query(`UPDATE feature_flags SET is_enabled = true, rollout_pct = 0, rules = $1::jsonb WHERE key = 'run_batch_approval'`, [JSON.stringify({ tenant_ids: [T1] })]);
    app = await bootstrapE2EApp();
  }, 60000);

  afterAll(async () => {
    for (const f of flagsBefore) {
      await admin?.query(`UPDATE feature_flags SET is_enabled = $2, rollout_pct = $3, rules = $4::jsonb WHERE key = $1`,
        [f.key, f.is_enabled, f.rollout_pct, JSON.stringify(f.rules)]).catch(() => undefined);
    }
    // this spec's queued payouts must never be paid by another suite's tick: cancel them
    await admin?.query(`UPDATE payouts SET status = 'cancelled' WHERE id = ANY($1::uuid[]) AND status = 'queued'`, [P]).catch(() => undefined);
    await app?.close(); await pools?.onModuleDestroy(); await admin?.end();
  });

  it('every new flag is seeded OFF (false, 100 %, no rules) — and the touched flags were OFF before this spec', () => {
    const byKey = Object.fromEntries(flagsBefore.map((f) => [f.key, [f.is_enabled, f.rollout_pct, f.rules]]));
    expect(byKey.run_batch_approval).toEqual([false, 100, {}]);
    expect(byKey.settlement_statements_nightly).toEqual([false, 100, {}]);
    expect(byKey.settlement_cycles?.[0]).toBe(false);
  });

  describe('R-1 · the run batch is signed by two members of the organisation that owns the money', () => {
    it('OFF for the tenant: 409 RUN_BATCH_APPROVAL_OFF and nothing changes (no maker, no audit row)', async () => {
      const r = await submit('C', B.off, randomUUID(), T2);
      expect([r.status, r.body?.error?.code]).toEqual([409, 'RUN_BATCH_APPROVAL_OFF']);
      expect(await batchRow(B.off)).toEqual({ status: 'open', prepared_by: null, prepared: false, decided_by: null, items: null });
      expect(await audits('payout.run_batch_submitted', B.off)).toEqual([]);
    });

    it('no Idempotency-Key → 400; a non-run batch → 409 RUN_BATCH_NOT_A_RUN; neither moves anything', async () => {
      expect((await submit('A', B.coop, null)).status).toBe(400);
      const r = await submit('A', B.settlement);
      expect([r.status, r.body?.error?.code]).toEqual([409, 'RUN_BATCH_NOT_A_RUN']);
      expect((await batchRow(B.coop)).status).toBe('open');
      expect((await batchRow(B.settlement)).status).toBe('open');
    });

    it('a stranger, and a LENDER\'s person (a partner member, not a member of the tenant), holding the permission → 403 RUN_BATCH_MAKER_NOT_MEMBER', async () => {
      for (const who of ['stranger', 'lender']) {
        const r = await submit(who, B.coop);
        expect([who, r.status, r.body?.error?.code]).toEqual([who, 403, 'RUN_BATCH_MAKER_NOT_MEMBER']);
      }
      expect(await batchRow(B.coop)).toEqual({ status: 'open', prepared_by: null, prepared: false, decided_by: null, items: null });
    });

    it('submit as A → pending_approval, A the maker, items frozen at the server\'s sum, ONE audit row; the same key replays; a new key → RUN_BATCH_NOT_OPEN', async () => {
      const key = randomUUID();
      const r = await submit('A', B.coop, key);
      expect(r.status).toBe(201);
      expect(r.body.data).toEqual({ batchId: B.coop, batchType: 'coop_dividend', status: 'pending_approval', preparedBy: U.A, itemsTotalMinor: '10000', count: 2, needsChecker: true,
        cutOffAt: CUT, executeAt: EXEC });
      expect(await batchRow(B.coop)).toEqual({ status: 'pending_approval', prepared_by: U.A, prepared: true, decided_by: null, items: '10000' });
      const again = await submit('A', B.coop, key);
      expect([again.status, again.body.data]).toEqual([201, r.body.data]);
      const a = await audits('payout.run_batch_submitted', B.coop);
      expect(a.map((x) => [x.actor_user_id, x.new_value.status, x.new_value.preparedBy])).toEqual([[U.A, 'pending_approval', U.A]]);
      const third = await submit('B', B.coop);
      expect([third.status, third.body?.error?.code]).toEqual([409, 'RUN_BATCH_NOT_OPEN']);
      expect((await batchRow(B.coop)).prepared_by).toBe(U.A);
    });

    it('R-2 · kv_admin reads the aggregate (T1: 1 pending, 3 open, 17000 INR held) — and no payout_batches row without a tenant context', async () => {
      const s = await asRole('kv_admin', null, `SELECT * FROM platform_payout_batch_summary() WHERE tenant_id = $1`, [T1]);
      expect(s.code).toBeNull();
      expect(s.rows.map((x) => ({ ...x }))).toEqual([{ tenant_id: T1, open_count: '3', pending_approval_count: '1', approved_count: '0', executing_count: '0',
        held_minor: '17000', currency_code: 'INR', oldest_pending_seconds: expect.any(String) }]);
      expect(Number(s.rows[0].oldest_pending_seconds)).toBeGreaterThanOrEqual(0);
      const rows = await asRole('kv_admin', null, `SELECT count(*)::int AS n FROM payout_batches`);
      expect([rows.code, rows.rows[0]?.n]).toEqual([null, 0]);
      const app2 = await asRole('kv_app', T1, `SELECT * FROM platform_payout_batch_summary()`);
      expect(app2.code).toBe('42501');
    });

    it('R-2 · the function\'s declared result (pg_proc) is the eight aggregate columns — no payee, bank, user, maker, checker or note', async () => {
      const r = (await admin.query(
        `SELECT p.proargnames AS names, p.proargmodes::text[] AS modes, p.prosecdef AS definer,
                has_function_privilege('public', p.oid, 'EXECUTE') AS public_exec, has_function_privilege('kv_admin', p.oid, 'EXECUTE') AS admin_exec
           FROM pg_proc p WHERE p.oid = 'platform_payout_batch_summary()'::regprocedure`)).rows[0];
      const out = (r.names as string[]).filter((_: string, i: number) => (r.modes as string[])[i] === 't');
      expect(out).toEqual(['tenant_id', 'open_count', 'pending_approval_count', 'approved_count', 'executing_count', 'held_minor', 'currency_code', 'oldest_pending_seconds']);
      for (const c of out) expect([c, /payee|bank|user|account|maker|checker|prepared|decided|note|phone|name|vault|ifsc/i.test(c)]).toEqual([c, false]);
      expect([r.definer, r.public_exec, r.admin_exec]).toEqual([true, false, true]);
      // no policy lets kv_admin read payout rows across tenants
      expect((await admin.query(`SELECT count(*)::int AS n FROM pg_policies WHERE tablename IN ('payout_batches', 'payouts') AND 'kv_admin' = ANY(roles)`)).rows[0].n).toBe(0);
    });

    it('approve as A (the maker) → 403 PAYOUT_BATCH_SAME_PERSON; a stranger or the lender\'s person → 403 RUN_BATCH_CHECKER_NOT_MEMBER; still pending', async () => {
      const own = await decide('A', B.coop, 'approved');
      expect([own.status, own.body?.error?.code]).toEqual([403, 'PAYOUT_BATCH_SAME_PERSON']);
      for (const who of ['stranger', 'lender']) {
        const r = await decide(who, B.coop, 'approved');
        expect([who, r.status, r.body?.error?.code]).toEqual([who, 403, 'RUN_BATCH_CHECKER_NOT_MEMBER']);
      }
      expect(await batchRow(B.coop)).toMatchObject({ status: 'pending_approval', decided_by: null });
      expect(await audits('payout.batch_decided', B.coop)).toEqual([]);
    });

    it('approve as B → approved, B the checker against a passing pre-flight, ONE audit row', async () => {
      const r = await decide('B', B.coop, 'approved');
      expect(r.status).toBe(201);
      expect([r.body.data.status, r.body.data.preflight.passed]).toEqual(['approved', true]);
      expect(await batchRow(B.coop)).toEqual({ status: 'approved', prepared_by: U.A, prepared: true, decided_by: U.B, items: '10000' });
      expect((await audits('payout.batch_decided', B.coop)).map((x) => [x.actor_user_id, x.new_value.status])).toEqual([[U.B, 'approved']]);
    });

    it('the loan-disbursement run: submitted by B, rejected (with its reason) by A — the other member; its claims go back to the queue', async () => {
      expect((await submit('B', B.loan)).status).toBe(201);
      const r = await decide('A', B.loan, 'rejected', 'the loan list needs a second look before any money leaves');
      expect([r.status, r.body.data.status, r.body.data.releasedClaims]).toEqual([201, 'rejected', 1]);
      expect(await batchRow(B.loan)).toMatchObject({ status: 'rejected', prepared_by: U.B, decided_by: U.A });
    });

    it('kv_app, straight at the table: a bare move, a stranger maker, a non-run batch → PAYOUT_BATCH_ILLEGAL_TRANSITION (0272); a member submit passes', async () => {
      const bare = await asRole('kv_app', T1, `UPDATE payout_batches SET status = 'pending_approval' WHERE id = $1`, [B.probe]);
      expect([bare.code, bare.message]).toEqual(['23514', expect.stringContaining('PAYOUT_BATCH_ILLEGAL_TRANSITION (0272)')]);
      const stranger = await asRole('kv_app', T1, `UPDATE payout_batches SET status = 'pending_approval', prepared_by = $2, prepared_at = now(), ${CLOCK} WHERE id = $1`, [B.probe, U.stranger]);
      expect(stranger.message).toContain('PAYOUT_BATCH_ILLEGAL_TRANSITION (0272)');
      const lender = await asRole('kv_app', T1, `UPDATE payout_batches SET status = 'pending_approval', prepared_by = $2, prepared_at = now(), ${CLOCK} WHERE id = $1`, [B.probe, U.lender]);
      expect(lender.message).toContain('PAYOUT_BATCH_ILLEGAL_TRANSITION (0272)');
      const notRun = await asRole('kv_app', T1, `UPDATE payout_batches SET status = 'pending_approval', prepared_by = $2, prepared_at = now(), ${CLOCK} WHERE id = $1`, [B.settlement, U.A]);
      expect(notRun.message).toContain('PAYOUT_BATCH_ILLEGAL_TRANSITION (0272)');
      const onlyMaker = await asRole('kv_app', T1, `UPDATE payout_batches SET prepared_by = $2, prepared_at = now() WHERE id = $1`, [B.probe, U.A]);
      expect(onlyMaker.message).toContain('PAYOUT_BATCH_FROZEN_FIELD');
      // lead (Law 9): an app session names ITSELF as the maker — B's session naming A is refused
      const impostor = await asRole('kv_app', T1, `UPDATE payout_batches SET status = 'pending_approval', prepared_by = $2, prepared_at = now(), ${CLOCK}, updated_at = now() WHERE id = $1`, [B.probe, U.A], U.B);
      expect([impostor.code, impostor.message]).toEqual(['23514', expect.stringContaining('PAYOUT_BATCH_ILLEGAL_TRANSITION (0272)')]);
      const ok = await asRole('kv_app', T1, `UPDATE payout_batches SET status = 'pending_approval', prepared_by = $2, prepared_at = now(), ${CLOCK}, updated_at = now() WHERE id = $1 RETURNING status`, [B.probe, U.A], U.A);
      expect([ok.code, ok.rows]).toEqual([null, [{ status: 'pending_approval' }]]);   // rolled back
      expect((await batchRow(B.probe)).status).toBe('open');
    });

    it('kv_app, straight at the table: a run batch decided by a non-member (the lender\'s person) → RUN_BATCH_CHECKER_NOT_MEMBER (0272)', async () => {
      const c = await admin.connect();
      try {
        await c.query('BEGIN'); await c.query('SET LOCAL ROLE kv_app');
        await c.query(`SELECT set_config('app.tenant_id', $1, true)`, [T1]);
        await c.query(`SELECT set_config('app.user_id', $1, true)`, [U.A]);
        await c.query(`UPDATE payout_batches SET status = 'pending_approval', prepared_by = $2, prepared_at = now(), ${CLOCK} WHERE id = $1`, [B.probe, U.A]);
        await c.query(`SELECT set_config('app.user_id', $1, true)`, [U.lender]);
        await c.query('SAVEPOINT s');
        const err = await c.query(`UPDATE payout_batches SET status = 'approved', decided_by = $2, decided_at = now() WHERE id = $1`, [B.probe, U.lender]).then(() => null, (e: { message: string }) => e.message);
        expect(err).toContain('RUN_BATCH_CHECKER_NOT_MEMBER (0272)');
        await c.query('ROLLBACK TO SAVEPOINT s');
        // lead (Law 9): an app session signs as ITSELF — A's session (the maker) signing in B's name is refused
        await c.query(`SELECT set_config('app.user_id', $1, true)`, [U.A]);
        const forged = await c.query(`UPDATE payout_batches SET status = 'approved', decided_by = $2, decided_at = now() WHERE id = $1`, [B.probe, U.B]).then(() => null, (e: { message: string }) => e.message);
        expect(forged).toContain('RUN_BATCH_CHECKER_NOT_MEMBER (0272)');
        await c.query('ROLLBACK TO SAVEPOINT s');
        await c.query(`SELECT set_config('app.user_id', $1, true)`, [U.B]);
        const ok = await c.query(`UPDATE payout_batches SET status = 'rejected', decided_by = $2, decided_at = now(), decision_note = 'a member decides it, inside a rolled-back probe' WHERE id = $1`, [B.probe, U.B]);
        expect(ok.rowCount).toBe(1);
      } finally { await c.query('ROLLBACK').catch(() => undefined); c.release(); }
      expect((await batchRow(B.probe)).status).toBe('open');
    });
  });

  describe('R-3 · the owner-run backfill (db/scripts/backfill-settlement-statements.js, real)', () => {
    const tR = randomUUID(); const tCyc = randomUUID();
    const S: Record<string, string> = {};
    const D1 = '2025-02-03'; const D2 = '2025-02-04';
    const setFlag = (key: string, on: boolean, rules: Record<string, unknown> = {}, pct = 100) =>
      admin.query(`UPDATE feature_flags SET is_enabled = $2, rollout_pct = $3, rules = $4::jsonb WHERE key = $1`, [key, on, pct, JSON.stringify(rules)]);
    const script = (...args: string[]) => {
      const r = spawnSync(process.execPath, [resolve(REPO, 'db/scripts/backfill-settlement-statements.js'), '--json', ...args], {
        cwd: REPO, encoding: 'utf8', timeout: 180000,
        env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', USER: process.env.USER ?? '', ...(process.env.PGUSER ? { PGUSER: process.env.PGUSER } : {}),
          MIGRATION_DATABASE_URL: ADMIN_URL as string, DATABASE_URL: APP_URL as string, LOG_FORMAT: 'json', TZ: 'UTC' },
      });
      const at = r.stdout.indexOf('{\n');
      return { status: r.status, json: at >= 0 ? JSON.parse(r.stdout.slice(at)) : null };
    };
    const statements = async (tenant: string) => (await admin.query(
      `SELECT seller_user_id::text AS s, period_start::text AS ps, period_end::text AS pe FROM settlement_statements WHERE tenant_id = $1 ORDER BY seller_user_id, period_start`, [tenant])).rows;
    const openLines = async (tenant: string) => (await admin.query(`SELECT count(*)::int AS n FROM settlement_lines WHERE tenant_id = $1 AND statement_id IS NULL`, [tenant])).rows[0].n as number;

    beforeAll(async () => {
      await makeTenant(admin, tR, 'F15 backfill'); await makeTenant(admin, tCyc, 'F15 cycle-owned');
      for (const k of ['r1', 'r2', 'c1']) S[k] = await makeUser(admin, randomUUID());
      const line = (tenant: string, seller: string, gross: number, at: string) => admin.query(
        `INSERT INTO settlement_lines (tenant_id, seller_user_id, order_id, gross_minor, net_minor, created_at) VALUES ($1, $2, $3, $4, $4, $5::timestamptz)`,
        [tenant, seller, randomUUID(), gross, at]);
      // mid-day in India (06:30Z = 12:00 IST)
      await line(tR, S.r1, 1000, `${D1}T06:30:00Z`); await line(tR, S.r1, 2000, `${D2}T06:30:00Z`); await line(tR, S.r2, 3000, `${D2}T07:30:00Z`);
      await line(tCyc, S.c1, 9000, `${D1}T06:30:00Z`);
      await setFlag('settlement_statements_nightly', false);
      await setFlag('settlement_cycles', true, { tenant_ids: [tCyc] }, 0);
    }, 30000);

    afterAll(async () => {
      await setFlag('settlement_statements_nightly', false);
    });

    it('a --until of yesterday (the nightly job\'s) or later is refused (exit 2)', () => {
      expect(script('--until', '2999-01-01').status).toBe(2);
    });

    it('the DRY RUN (default) lists the backlog per IST day, oldest first: tR to statement, the cycle-owned tenant to skip; nothing changes', async () => {
      const r = script('--until', D2);
      expect(r.status).toBe(0);
      expect([r.json.mode, r.json.until, r.json.nightlyOn, r.json.seesEveryTenant]).toEqual(['dry-run', D2, false, true]);
      const mine = (r.json.backlog as Array<Record<string, unknown>>).filter((x) => ([tR, tCyc] as string[]).includes(x.tenant_id as string))
        .map((x) => [x.day, x.tenant_id, x.seller_user_id, x.lines, x.gross_minor, x.action]);
      expect(mine).toEqual(expect.arrayContaining([
        [D1, tR, S.r1, 1, '1000', 'statement'], [D2, tR, S.r1, 1, '2000', 'statement'], [D2, tR, S.r2, 1, '3000', 'statement'],
        [D1, tCyc, S.c1, 1, '9000', 'skip: settlement_cycles ON']]));
      expect(mine).toHaveLength(4);
      expect(r.json.days).toEqual([...r.json.days].sort());
      expect(r.json.days).toEqual(expect.arrayContaining([D1, D2]));
      expect([await statements(tR), await openLines(tR), await openLines(tCyc)]).toEqual([[], 3, 1]);
    });

    it('--apply with settlement_statements_nightly OFF → refused (exit 3), nothing written', async () => {
      const r = script('--until', D2, '--apply');
      expect([r.status, r.json?.refused]).toEqual([3, 'settlement_statements_nightly is OFF']);
      expect([await statements(tR), await openLines(tR), await openLines(tCyc)]).toEqual([[], 3, 1]);
    });

    it('--apply with the flag ON → one statement per (seller, IST day), oldest day first; the cycle-owned tenant is skipped; a re-run makes none', async () => {
      await setFlag('settlement_statements_nightly', true);
      try {
        const r = script('--until', D2, '--apply');
        expect([r.status, r.json?.mode]).toEqual([0, 'apply']);
        const days = (r.json.days as Array<{ day: string }>).map((d) => d.day);
        expect(days).toEqual([...days].sort());
        expect(await statements(tR)).toEqual(expect.arrayContaining([
          { s: S.r1, ps: D1, pe: D2 }, { s: S.r1, ps: D2, pe: '2025-02-05' }, { s: S.r2, ps: D2, pe: '2025-02-05' }]));
        expect(await statements(tR)).toHaveLength(3);
        expect([await openLines(tR), await openLines(tCyc), (await statements(tCyc)).length]).toEqual([0, 1, 0]);
        // documents only: no ledger row for either tenant
        expect((await admin.query(`SELECT count(*)::int AS n FROM ledger_entries WHERE tenant_id = ANY($1::uuid[])`, [[tR, tCyc]])).rows[0].n).toBe(0);

        const again = script('--until', D2, '--apply');
        expect([again.status, again.json?.generated]).toEqual([0, 0]);
        expect(await statements(tR)).toHaveLength(3);
        expect([await openLines(tCyc), (await statements(tCyc)).length]).toEqual([1, 0]);
      } finally { await setFlag('settlement_statements_nightly', false); }
    }, 400000);
  });
});
