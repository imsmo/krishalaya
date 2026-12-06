// src/__tests__/follow16-same-clock.integration.spec.ts · PC-56 FOLLOW-16 F15-1 — A RUN BATCH KEEPS THE SAME CLOCK (integration: the real
// app over HTTP, the real chain 0001–0273 + seeds, the kv_app role, the real claim).
//
// Every flag as seeded (OFF); `run_batch_approval` is switched on ONLY for this spec's tenant (rules.tenant_ids), `online_payments` for the
// desk — both restored after. The tenant's `payouts.batch_cut_off_minutes` is set to 45 (not the default 30), so "the same setting" is seen.
//   (1) the same rule: for one tenant and one execution instant, a submitted run batch and a maker's prepared batch get IDENTICAL
//       cut_off_at / execute_at (execute_at − 45 min); a too-soon instant is refused for both (PAYOUT_BATCH_WINDOW_TOO_SOON), nothing moves;
//   (2) approval is not "pay now": approved by a second member, the batch's queued payouts are NOT taken by the real claim
//       (PayoutRepository.claimQueued) before execute_at, the payouts trigger refuses them (PAYOUT_BATCH_NOT_DUE), and the close does not
//       list the batch;
//   (3) a later write of either column is refused (kv_app and the owner: PAYOUT_BATCH_FROZEN_FIELD; earlier / NULL:
//       PAYOUT_BATCH_EXECUTE_AT_EARLIER); a direct kv_app submit WITHOUT the clock, with a passed cut-off, or with cut-off after execute is
//       refused (PAYOUT_BATCH_ILLEGAL_TRANSITION (0272)); WITH the clock it passes (rolled back);
//   (4) 0273's grant: kv_app UPDATE on exactly cut_off_at / execute_at more than 0272; no other role gained either column.
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { Pool, type PoolClient } from 'pg';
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
import { PayoutRepository } from '../modules/payments/repositories/payout.repository';
import { PayoutBatchRepository } from '../modules/payments/repositories/payout-batch.repository';

const APP_URL = process.env.DATABASE_URL;
const ADMIN_URL = process.env.DATABASE_ADMIN_URL;
const run = APP_URL && ADMIN_URL ? describe : describe.skip;
const FLAGS = ['online_payments', 'run_batch_approval'];
const PERMS = ['payout.prepare', 'payout.approve'];
const MIN = 60_000;

run('PC-56 FOLLOW-16 · a run batch keeps the same clock (integration)', () => {
  let app: INestApplication; let admin: Pool; let pools: PgPoolProvider;
  let flagsBefore: Array<{ key: string; is_enabled: boolean; rollout_pct: number; rules: unknown }> = [];
  const T1 = randomUUID();
  const U: Record<string, string> = {};
  const B: Record<string, string> = {};
  const P: Record<string, string[]> = {};
  // one execution instant, three hours ahead (whole seconds: the API speaks ISO), and the tenant's own cut-off of 45 minutes
  const EXEC = new Date(Math.floor((Date.now() + 3 * 3600_000) / 1000) * 1000).toISOString();
  const CUT = new Date(Date.parse(EXEC) - 45 * MIN).toISOString();

  const tok = (who: string) => authHeaders(mintToken(app, { userId: U[who], tenantId: T1, perms: PERMS, roles: ['tenant_admin'] }), T1);
  const submit = (who: string, batch: string, executeAt: string = EXEC) =>
    request(app.getHttpServer()).post(`/v1/payouts/batches/${batch}/submit`).set(tok(who)).set('Idempotency-Key', randomUUID()).send({ executeAt });
  const prepare = (who: string, batchType: string, executeAt: string = EXEC) =>
    request(app.getHttpServer()).post('/v1/payouts/batches').set(tok(who)).set('Idempotency-Key', randomUUID()).send({ batchType, executeAt });
  const decide = (who: string, batch: string, decision: 'approved' | 'rejected', note?: string) =>
    request(app.getHttpServer()).post(`/v1/payouts/batches/${batch}/decision`).set(tok(who)).send(note ? { decision, note } : { decision });
  const clock = async (id: string) => (await admin.query(
    `SELECT status, cut_off_at, execute_at, prepared_by FROM payout_batches WHERE id = $1`, [id])).rows[0] as
    { status: string; cut_off_at: Date | null; execute_at: Date | null; prepared_by: string | null };
  const member = (user: string, role: string, kyc = 'none') => admin.query(
    `INSERT INTO user_tenant_roles (id, user_id, tenant_id, role_id, kyc_status, is_active)
     SELECT gen_random_uuid(), $1, $2, r.id, $4, true FROM roles r WHERE r.code = $3 ON CONFLICT (user_id, tenant_id, role_id) DO NOTHING`, [user, T1, role, kyc]);
  const openBatch = async (batchType: string) => {
    const id = randomUUID();
    await admin.query(`INSERT INTO payout_batches (id, tenant_id, batch_type, total_minor, count, status) VALUES ($1, $2, $3, 0, 0, 'open')`, [id, T1, batchType]);
    P[id] = [];
    return id;
  };
  const payoutInto = async (batch: string, user: string, bank: string, purpose: string, amount: number) => {
    const id = randomUUID();
    await admin.query(
      `INSERT INTO payouts (id, tenant_id, user_id, bank_account_id, purpose_id, reference_type, reference_id, amount_minor, currency_code, status,
                            provider_code, idempotency_key, batch_id)
       VALUES ($1, $2, $3, $4, (SELECT id FROM lookup_values WHERE type_code = 'payout_purpose' AND code = $5 AND tenant_id IS NULL LIMIT 1),
               'follow16_fixture', $1, $6, 'INR', 'queued', 'razorpayx', $7, $8)`,
      [id, T1, user, bank, purpose, amount, `f16:${id}`, batch]);
    P[batch].push(id);
    return id;
  };
  /** One statement (or a few) in a transaction that is ALWAYS rolled back; as `role` when given (the owner otherwise). */
  const rolledBack = async <T>(role: 'kv_app' | null, user: string | null, fn: (c: PoolClient) => Promise<T>): Promise<T> => {
    const c = await admin.connect();
    try {
      await c.query('BEGIN');
      if (role) await c.query(`SET LOCAL ROLE ${role}`);
      await c.query(`SELECT set_config('app.tenant_id', $1, true)`, [T1]);
      if (user) await c.query(`SELECT set_config('app.user_id', $1, true)`, [user]);
      return await fn(c);
    } finally { await c.query('ROLLBACK').catch(() => undefined); c.release(); }
  };
  const attempt = (role: 'kv_app' | null, user: string | null, sql: string, params: unknown[]) =>
    rolledBack(role, user, (c) => c.query(sql, params).then(
      (r) => ({ code: null as string | null, message: null as string | null, rows: r.rows }),
      (e: { code?: string; message?: string }) => ({ code: e.code ?? null, message: e.message ?? null, rows: [] as unknown[] })));

  beforeAll(async () => {
    admin = new Pool({ connectionString: ADMIN_URL });
    flagsBefore = (await admin.query(`SELECT key, is_enabled, rollout_pct, rules FROM feature_flags WHERE key = ANY($1::text[]) ORDER BY key`, [FLAGS])).rows;
    await makeTenant(admin, T1, 'F16 same clock');
    for (const k of ['A', 'B', 'payee']) U[k] = await makeUser(admin, randomUUID());
    await member(U.A, 'tenant_admin'); await member(U.B, 'tenant_admin'); await member(U.payee, 'farmer', 'verified');
    // THE TENANT'S OWN CUT-OFF (0143's setting) — 45, not the default 30
    await admin.query(`INSERT INTO tenant_settings (tenant_id, key, value) VALUES ($1, 'payouts.batch_cut_off_minutes', '45'::jsonb)`, [T1]);
    const bank = randomUUID();
    await admin.query(`INSERT INTO bank_accounts (id, user_id, tenant_id, account_kind, vault_ref) VALUES ($1, $2, $3, 'upi', 'f16_payee')`, [bank, U.payee, T1]);
    await markBankVerified(admin, bank, T1);

    B.coop = await openBatch('coop_dividend');
    await payoutInto(B.coop, U.payee, bank, 'dividend', 3000); await payoutInto(B.coop, U.payee, bank, 'dividend', 2000);
    B.loan = await openBatch('loan_disbursement');
    await payoutInto(B.loan, U.payee, bank, 'loan_disbursal', 4000);
    B.probe = await openBatch('coop_patronage_bonus');

    // the organisation's main balance — the decision's pre-flight (funds_available) reads it
    const cfg = new AppConfig({ NODE_ENV: 'test', DATABASE_URL: APP_URL, JWT_ACCESS_SECRET: randomUUID() + randomUUID(), AUTH_HASH_PEPPER: randomUUID() + randomUUID(), SHARD_COUNT: '1' });
    pools = new PgPoolProvider(cfg);
    const uow = new PgUnitOfWork(pools, new ShardRouter(cfg));
    const wallet = new InProcessWalletClient(new LedgerRepository());
    await uow.run(T1, async (tx) => {
      await wallet.post(tx, { tenantId: T1, txnType: 'order_payment', idempotencyKey: `f16-fund:${randomUUID()}`,
        legs: [{ account: { kind: 'tenant', tenantId: T1, accountCode: 'main', currencyCode: 'INR' }, amountMinor: 100000n }, { account: platform(PlatformAccount.Gateway), amountMinor: -100000n }] });
    }, { userId: 'system' });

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
    await admin?.query(`UPDATE payouts SET status = 'cancelled' WHERE id = ANY($1::uuid[]) AND status = 'queued'`, [Object.values(P).flat()]).catch(() => undefined);
    await app?.close(); await pools?.onModuleDestroy(); await admin?.end();
  });

  it('the flags this spec touches were seeded OFF', () => {
    expect(flagsBefore.find((f) => f.key === 'run_batch_approval')).toMatchObject({ is_enabled: false, rollout_pct: 100, rules: {} });
  });

  describe('(1) the same rule as a prepared batch, for the same tenant and instant', () => {
    it('a too-soon instant (cut-off already past under the tenant\'s 45 min) → 400 PAYOUT_BATCH_WINDOW_TOO_SOON for BOTH; the run batch stays open, clockless', async () => {
      const soon = new Date(Date.now() + 30 * MIN).toISOString();
      const s = await submit('A', B.coop, soon);
      expect([s.status, s.body?.error?.code]).toEqual([400, 'PAYOUT_BATCH_WINDOW_TOO_SOON']);
      const p = await prepare('A', 'f16_normal_soon', soon);
      expect([p.status, p.body?.error?.code]).toEqual([400, 'PAYOUT_BATCH_WINDOW_TOO_SOON']);
      expect(await clock(B.coop)).toEqual({ status: 'open', cut_off_at: null, execute_at: null, prepared_by: null });
    });

    it('no executeAt → 422 (the body is the prepare body\'s field, validated by the house ZodBody pipe); the batch is unchanged', async () => {
      const r = await request(app.getHttpServer()).post(`/v1/payouts/batches/${B.coop}/submit`).set(tok('A')).set('Idempotency-Key', randomUUID()).send({});
      expect(r.status).toBe(422);
      expect((await clock(B.coop)).status).toBe('open');
    });

    it('submit (A) and prepare (B) at one instant → IDENTICAL cut_off_at / execute_at in the database: execute_at − the tenant\'s 45 minutes', async () => {
      const s = await submit('A', B.coop);
      expect(s.status).toBe(201);
      expect([s.body.data.cutOffAt, s.body.data.executeAt]).toEqual([CUT, EXEC]);
      const p = await prepare('B', 'f16_normal');
      expect(p.status).toBe(201);
      expect([p.body.data.cutOffAt, p.body.data.executeAt]).toEqual([CUT, EXEC]);
      const run = await clock(B.coop);
      const normal = await clock(p.body.data.batchId);
      expect(run).toMatchObject({ status: 'pending_approval', prepared_by: U.A });
      expect([run.cut_off_at?.toISOString(), run.execute_at?.toISOString()]).toEqual([normal.cut_off_at?.toISOString(), normal.execute_at?.toISOString()]);
      expect([run.cut_off_at?.toISOString(), run.execute_at?.toISOString()]).toEqual([CUT, EXEC]);
      // the submit's audit row names the clock
      const a = (await admin.query(`SELECT new_value FROM audit_log WHERE action = 'payout.run_batch_submitted' AND entity_id = $1`, [B.coop])).rows;
      expect(a.map((x) => [x.new_value.cutOffAt, x.new_value.executeAt])).toEqual([[CUT, EXEC]]);
    });
  });

  describe('(2) approval does not make it due before execute_at', () => {
    it('approved by B → approved; the real claim takes none of its payouts, the payouts trigger refuses them (NOT_DUE), the close does not list it', async () => {
      const d = await decide('B', B.coop, 'approved');
      expect([d.status, d.body?.data?.status]).toEqual([201, 'approved']);
      const row = await clock(B.coop);
      expect([row.status, row.execute_at?.toISOString()]).toEqual(['approved', EXEC]);

      // the claim that moves the money (PayoutRepository.claimQueued), run for real in a rolled-back owner transaction
      const claimed = await rolledBack(null, null, (c) => new PayoutRepository({} as never).claimQueued({ tenantId: T1, query: c.query.bind(c) } as never, 10000));
      expect(claimed.filter((x) => P[B.coop].includes(x.id))).toEqual([]);
      // the guarantee under it: 0257's trigger, for the owner too
      for (const id of P[B.coop]) {
        const r = await attempt(null, null, `UPDATE payouts SET status = 'processing' WHERE id = $1`, [id]);
        expect([id, r.code, r.message]).toEqual([id, '23514', expect.stringContaining('PAYOUT_BATCH_NOT_DUE')]);
      }
      // and the close's candidate list (approved-and-due) does not hold it
      const candidates = await rolledBack(null, null, (c) => new PayoutBatchRepository({} as never).closeCandidates({ tenantId: T1, query: c.query.bind(c) } as never, 100000));
      expect(candidates).not.toContain(B.coop);
      expect((await admin.query(`SELECT count(*)::int AS n FROM payouts WHERE id = ANY($1::uuid[]) AND status = 'queued'`, [P[B.coop]])).rows[0].n).toBe(2);
    });
  });

  describe('(3) the clock is written once: a later write is refused; a submit without it is refused', () => {
    it('on the approved run batch: later / earlier / NULL, as kv_app and as the owner — all refused by name', async () => {
      for (const role of ['kv_app', null] as const) {
        const later = await attempt(role, U.A, `UPDATE payout_batches SET execute_at = execute_at + interval '1 day' WHERE id = $1`, [B.coop]);
        expect([role, later.code, later.message]).toEqual([role, '23514', expect.stringContaining('PAYOUT_BATCH_FROZEN_FIELD')]);
        const cut = await attempt(role, U.A, `UPDATE payout_batches SET cut_off_at = cut_off_at + interval '10 minutes' WHERE id = $1`, [B.coop]);
        expect([role, cut.code, cut.message]).toEqual([role, '23514', expect.stringContaining('PAYOUT_BATCH_FROZEN_FIELD')]);
        for (const v of [`now()`, 'NULL']) {
          const r = await attempt(role, U.A, `UPDATE payout_batches SET execute_at = ${v} WHERE id = $1`, [B.coop]);
          expect([role, v, r.code, r.message]).toEqual([role, v, '23514', expect.stringContaining('PAYOUT_BATCH_EXECUTE_AT_EARLIER')]);
        }
      }
      expect((await clock(B.coop)).execute_at?.toISOString()).toBe(EXEC);
    });

    it('on an open run batch: the clock alone (no submit) is refused; a second clock write after the submit is refused', async () => {
      const alone = await attempt('kv_app', U.A, `UPDATE payout_batches SET cut_off_at = now() + interval '1 hour', execute_at = now() + interval '2 hours' WHERE id = $1`, [B.probe]);
      expect([alone.code, alone.message]).toEqual(['23514', expect.stringContaining('PAYOUT_BATCH_FROZEN_FIELD')]);
      const twice = await rolledBack('kv_app', U.A, async (c) => {
        await c.query(`UPDATE payout_batches SET status = 'pending_approval', prepared_by = $2, prepared_at = now(), cut_off_at = now() + interval '1 hour', execute_at = now() + interval '2 hours' WHERE id = $1`, [B.probe, U.A]);
        return c.query(`UPDATE payout_batches SET execute_at = execute_at + interval '1 hour' WHERE id = $1`, [B.probe]).then(() => null, (e: { message: string }) => e.message);
      });
      expect(twice).toContain('PAYOUT_BATCH_FROZEN_FIELD');
    });

    it('a direct kv_app submit without the clock, with half of it, with a passed cut-off, or with cut-off after execute → PAYOUT_BATCH_ILLEGAL_TRANSITION (0272); with the clock it passes', async () => {
      const base = `UPDATE payout_batches SET status = 'pending_approval', prepared_by = $2, prepared_at = now()`;
      for (const [name, extra] of [
        ['no clock', ''],
        ['execute only', `, execute_at = now() + interval '2 hours'`],
        ['cut-off only', `, cut_off_at = now() + interval '1 hour'`],
        ['cut-off passed', `, cut_off_at = now() - interval '1 minute', execute_at = now() + interval '2 hours'`],
        ['cut-off after execute', `, cut_off_at = now() + interval '3 hours', execute_at = now() + interval '2 hours'`],
      ] as const) {
        const r = await attempt('kv_app', U.A, `${base}${extra} WHERE id = $1`, [B.probe, U.A]);
        expect([name, r.code, r.message]).toEqual([name, '23514', expect.stringContaining('PAYOUT_BATCH_ILLEGAL_TRANSITION (0272)')]);
      }
      const ok = await attempt('kv_app', U.A, `${base}, cut_off_at = now() + interval '1 hour', execute_at = now() + interval '2 hours' WHERE id = $1 RETURNING status`, [B.probe, U.A]);
      expect([ok.code, ok.rows]).toEqual([null, [{ status: 'pending_approval' }]]);   // rolled back
      expect(await clock(B.probe)).toEqual({ status: 'open', cut_off_at: null, execute_at: null, prepared_by: null });
    });

    it('the loan run: submitted by B at the same instant (same clock), rejected by A — the clock stays as written', async () => {
      const s = await submit('B', B.loan);
      expect([s.status, s.body.data.cutOffAt, s.body.data.executeAt]).toEqual([201, CUT, EXEC]);
      const r = await decide('A', B.loan, 'rejected', 'the loan list needs a second look before any money leaves');
      expect([r.status, r.body.data.status]).toEqual([201, 'rejected']);
      const row = await clock(B.loan);
      expect([row.status, row.cut_off_at?.toISOString(), row.execute_at?.toISOString()]).toEqual(['rejected', CUT, EXEC]);
    });
  });

  it('(4) 0273\'s grant: kv_app gained UPDATE on cut_off_at and execute_at; kv_relay, kv_admin, kv_wallet, kv_readonly did not; no table-wide UPDATE', async () => {
    const r = (await admin.query(
      `SELECT r.rolname, c.col, has_column_privilege(r.rolname, 'payout_batches', c.col, 'UPDATE') AS can
         FROM pg_roles r, unnest(ARRAY['cut_off_at', 'execute_at']) c(col)
        WHERE r.rolname IN ('kv_app', 'kv_relay', 'kv_admin', 'kv_wallet', 'kv_readonly') ORDER BY 1, 2`)).rows;
    expect(r.filter((x) => x.can).map((x) => `${x.rolname}.${x.col}`)).toEqual(['kv_app.cut_off_at', 'kv_app.execute_at']);
    expect((await admin.query(`SELECT has_table_privilege('kv_app', 'payout_batches', 'UPDATE') AS v`)).rows[0].v).toBe(false);
  });
});
