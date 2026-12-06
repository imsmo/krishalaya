// apps/admin-api/src/modules/platform-reports/__tests__/follow24-dashboard-counts.integration.spec.ts · PC-56 FOLLOW-24 D-1 (F23-4) — real Postgres.
//
// The service runs as kv_admin when KV_ADMIN_URL is set (no BYPASSRLS: FORCE RLS on payouts is exercised), otherwise on DATABASE_ADMIN_URL.
// Fixture rows are written by the owner with triggers off (the house fixture pattern; follow23-admin-word.integration). Every count is a
// DELTA of 0279's definer around this spec's own inserts (jest runs in band, nothing else writes payouts meanwhile), so the numbers are
// exact on a shared database. Proves:
//   • the dashboard tile shows REAL non-zero numbers for two tenants' payouts, read through platform_payout_status_counts() as kv_admin;
//   • kv_admin still cannot SELECT payouts rows directly (no tenant set → 0 rows, while the owner sees them);
//   • the function's signature carries no tenant / person / bank / amount column, and only kv_admin may execute it;
//   • reversed (money returned) vs not paid matches apps/api payoutDisplay for the same rows — one row per producer, plus the edge shapes;
//   • each dashboard read writes ONE audit row (payout.status_counts_read) naming the operator, the IP and the counts shown.
// Runs only when DATABASE_ADMIN_URL is set.
import { randomUUID } from 'node:crypto';
import { Pool, PoolClient } from 'pg';
import { AdminConfig } from '../../../core/config/admin-config';
import { AdminPool } from '../../../core/database/admin-pool';
import { AdminAuditWriter } from '../../../core/audit/admin-audit.writer';
import { PlatformReportsReadModel } from '../read-models/platform-reports.read-model';
import { ReportsPlaneRepository } from '../repositories/reports-plane.repository';
import { PlatformDashboardService } from '../services/platform-dashboard.service';
import { PayoutStatusCountsRow } from '../domain/dashboard-figures';
import { payoutDisplay, producerOf, ProducerColumns } from '../../payout-ops/domain/payout-display';
import { makeTenant, makeUser } from '../../../../test/integration-fixtures';

const APP_URL = process.env.DATABASE_ADMIN_URL ?? process.env.DATABASE_URL;
const SVC_URL = process.env.KV_ADMIN_URL ?? APP_URL;
const run = APP_URL ? describe : describe.skip;

type Row = ProducerColumns & { status: string; currency: string; tenant: string };
type Totals = Omit<PayoutStatusCountsRow, 'currencyCode'>;
const ZERO: Totals = { queued: 0, processing: 0, success: 0, failed: 0, cancelled: 0, reversedMoneyReturned: 0, notPaid: 0 };

run('FOLLOW-24 · D-1 the platform dashboard counts payouts through 0279\'s definer (integration, real Postgres)', () => {
  let pool: AdminPool; let inspect: Pool; let repo: ReportsPlaneRepository; let svc: PlatformDashboardService;
  let since = new Date(0);
  const operator = randomUUID();
  const T: string[] = []; const ALL: string[] = [];
  let payee = ''; let bankA = ''; let bankB = '';

  const byCurrency = async (): Promise<Map<string, Totals>> =>
    new Map((await repo.payoutStatusCounts(since)).map(({ currencyCode, ...t }) => [currencyCode, t]));
  const delta = (after: Map<string, Totals>, before: Map<string, Totals>, cur: string): Totals => {
    const a = after.get(cur) ?? ZERO; const b = before.get(cur) ?? ZERO;
    return Object.fromEntries(Object.keys(ZERO).map((k) => [k, a[k as keyof Totals] - b[k as keyof Totals]])) as Totals;
  };
  const insert = async (rows: Row[]) => {
    const c: PoolClient = await inspect.connect();
    try {
      await c.query('BEGIN'); await c.query('SET LOCAL session_replication_role = replica');
      for (const r of rows) {
        ALL.push(r.id);
        await c.query(
          `INSERT INTO payouts (id, tenant_id, user_id, bank_account_id, purpose_id, reference_type, reference_id, amount_minor, currency_code, status,
                                provider_code, idempotency_key, ledger_txn_id)
           VALUES ($1, $2, $3, $4, (SELECT id FROM lookup_values WHERE type_code = 'payout_purpose' AND code = 'dividend' AND tenant_id IS NULL LIMIT 1),
                   $5, $6, 2400, $7, $8, 'razorpayx', $9, $10)`,
          [r.id, r.tenant, r.userId, r.tenant === T[0] ? bankA : bankB, r.referenceType, r.referenceId, r.currency, r.status, r.idempotencyKey, r.ledgerTxnId]);
      }
      await c.query('COMMIT');
    } catch (e) { await c.query('ROLLBACK').catch(() => undefined); throw e; } finally { c.release(); }
  };
  const plain = (tenant: string, status: string, currency = 'INR'): Row => {
    const id = randomUUID();
    return { id, tenant, status, currency, userId: payee, idempotencyKey: `f24-plain:${id}`, ledgerTxnId: null, referenceType: null, referenceId: null };
  };
  // one reversed row per producer, and the edge shapes producerOf decides
  const shapes = (): Record<string, Row> => {
    const run1 = randomUUID(); const app = randomUUID(); const m = randomUUID(); const n = randomUUID(); const u = randomUUID();
    const r = (tenant: string, id: string, k: string, ledger: string | null, rt: string | null, rid: string | null, user: string | null = payee): Row =>
      ({ id, tenant, status: 'reversed', currency: 'INR', userId: user, idempotencyKey: k, ledgerTxnId: ledger, referenceType: rt, referenceId: rid });
    return {
      member: r(T[0], m, `payout:${m}`, randomUUID(), null, null),
      loan: r(T[0], randomUUID(), `loan-disb:${run1}:${app}`, null, 'loan_application', app),
      coop: r(T[1], randomUUID(), `coop-run:${run1}:${payee}`, null, 'coop_payout_run', run1),
      unidentified: r(T[1], randomUUID(), `f24-odd:${u}`, null, null, null),
      // edge shapes: a member key without its ledger leg; a member key in upper case; a loan key in upper case (still a loan)
      memberNoLedger: r(T[0], n, `payout:${n}`, null, null, null),
      memberUpperKey: r(T[1], u, `payout:${u.toUpperCase()}`, randomUUID(), null, null),
      loanUpperKey: r(T[1], randomUUID(), `LOAN-DISB:${run1.toUpperCase()}:${app.toUpperCase()}`, null, 'loan_application', app),
    };
  };

  beforeAll(async () => {
    const config = new AdminConfig({ NODE_ENV: 'test', DATABASE_ADMIN_URL: SVC_URL, ADMIN_JWT_SECRET: 's'.repeat(40) } as never);
    pool = new AdminPool(config);
    repo = new ReportsPlaneRepository(pool);
    svc = new PlatformDashboardService(new PlatformReportsReadModel(pool), repo, new AdminAuditWriter(pool));
    inspect = new Pool({ connectionString: APP_URL });
    since = new Date((await inspect.query(`SELECT now() - interval '1 minute' AS t`)).rows[0].t);
    T.push(await makeTenant(inspect), await makeTenant(inspect)); payee = await makeUser(inspect);
    bankA = randomUUID(); bankB = randomUUID();
    for (const [b, t] of [[bankA, T[0]], [bankB, T[1]]]) {
      await inspect.query(`INSERT INTO bank_accounts (id, user_id, tenant_id, account_kind, vault_ref) VALUES ($1, $2, $3, 'upi', 'f24_admin')`, [b, payee, t]);
    }
  }, 30000);

  afterAll(async () => {
    await inspect?.query(`UPDATE payouts SET status = 'cancelled' WHERE id = ANY($1::uuid[]) AND status = 'queued'`, [ALL]).catch(() => undefined);
    await inspect?.end(); await pool?.onModuleDestroy();
  });

  it('the service connects as kv_admin when KV_ADMIN_URL is set (the login the tile really uses)', async () => {
    const who = (await pool.query(`SELECT current_user AS u`)).rows[0].u;
    expect(who).toBe(process.env.KV_ADMIN_URL ? 'kv_admin' : who);
  });

  it('real, non-zero numbers for two tenants\' payouts: every status counted, per currency, exactly this spec\'s rows', async () => {
    const before = await byCurrency();
    const s = shapes();
    await insert([
      plain(T[0], 'queued'), plain(T[0], 'processing'), plain(T[0], 'success'), plain(T[0], 'success'), plain(T[0], 'failed'), plain(T[0], 'cancelled'),
      plain(T[1], 'success'), plain(T[1], 'failed'), plain(T[1], 'processing'), plain(T[1], 'success', 'USD'),
      s.member, s.loan, s.coop, s.unidentified,
    ]);
    const after = await byCurrency();
    expect(delta(after, before, 'INR')).toEqual({ queued: 1, processing: 2, success: 3, failed: 2, cancelled: 1, reversedMoneyReturned: 1, notPaid: 3 });
    expect(delta(after, before, 'USD')).toEqual({ ...ZERO, success: 1 });
    // the figure the old raw read (as kv_admin) showed as zero is now at least this spec's rows
    const all = await repo.payoutOutcomes(since);
    expect(all.succeeded).toBeGreaterThanOrEqual(4);
    expect(all.reversed + all.notPaid).toBeGreaterThanOrEqual(4);
  });

  it('kv_admin still cannot SELECT payouts rows directly — no tenant set, 0 rows — while the owner sees this spec\'s rows', async () => {
    const owner = (await inspect.query(`SELECT count(*)::int AS n FROM payouts WHERE id = ANY($1::uuid[])`, [ALL])).rows[0].n;
    expect(owner).toBe(ALL.length);
    expect(owner).toBeGreaterThan(0);
    if (!process.env.KV_ADMIN_URL) return;   // only meaningful as kv_admin (records-scripts/follow24/admin.sh sets KV_ADMIN_URL)
    const c = new Pool({ connectionString: SVC_URL, max: 1 });
    try {
      expect((await c.query(`SELECT current_user AS u, current_setting('app.tenant_id', true) AS t`)).rows[0]).toEqual({ u: 'kv_admin', t: null });
      expect((await c.query(`SELECT count(*)::int AS n FROM payouts`)).rows[0].n).toBe(0);
      expect((await c.query(`SELECT count(*)::int AS n FROM payouts WHERE id = ANY($1::uuid[])`, [ALL])).rows[0].n).toBe(0);
    } finally { await c.end(); }
  });

  it('the signature carries no PII and no amount; only kv_admin may execute it; it is a pinned definer', async () => {
    const sig = (await inspect.query(
      `SELECT x.n, x.m, format_type(x.t, NULL) AS t FROM pg_proc p,
              unnest(p.proargnames, p.proargmodes::text[], p.proallargtypes) WITH ORDINALITY AS x(n, m, t, o)
        WHERE p.oid = 'platform_payout_status_counts(timestamptz)'::regprocedure ORDER BY x.o`)).rows;
    expect(sig.map((r) => `${r.n}:${r.m}:${r.t}`)).toEqual(['p_since:i:timestamp with time zone', 'currency_code:t:character', 'queued:t:bigint',
      'processing:t:bigint', 'success:t:bigint', 'failed:t:bigint', 'cancelled:t:bigint', 'reversed_money_returned:t:bigint', 'not_paid:t:bigint']);
    for (const r of sig.filter((x) => x.m === 't')) expect(r.n).not.toMatch(/tenant|user|payee|bank|account|vault|phone|name|amount|minor|key|ledger|reference/i);
    const g = (await inspect.query(
      `SELECT r AS role, has_function_privilege(r, 'platform_payout_status_counts(timestamptz)', 'EXECUTE') AS x
         FROM unnest(ARRAY['public', 'kv_admin', 'kv_app', 'kv_relay', 'kv_wallet', 'kv_readonly', 'kv_partner']) r
        WHERE r = 'public' OR EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r)`)).rows;
    expect(Object.fromEntries(g.map((r) => [r.role, r.x]))).toMatchObject({ public: false, kv_admin: true, kv_app: false, kv_relay: false, kv_wallet: false });
    expect(g.filter((r) => r.x).map((r) => r.role)).toEqual(['kv_admin']);
    const d = (await inspect.query(
      `SELECT prosecdef AS d, provolatile AS v, proconfig::text AS c FROM pg_proc WHERE oid = 'platform_payout_status_counts(timestamptz)'::regprocedure`)).rows[0];
    expect(d).toEqual({ d: true, v: 's', c: '{"search_path=public, pg_temp"}' });
  });

  it('reversed (money returned) vs not paid matches payoutDisplay for the same rows — one row per producer, and the edge shapes', async () => {
    const s = shapes();
    const seen: Record<string, [string, boolean, Totals]> = {};
    for (const [name, row] of Object.entries(s)) {
      const before = await byCurrency();
      await insert([row]);
      const d = delta(await byCurrency(), before, 'INR');
      seen[name] = [producerOf(row), payoutDisplay(row).moneyReturned, d];
      // exactly one reversed row moved, on the side payoutDisplay names
      expect(d).toEqual({ ...ZERO, ...(payoutDisplay(row).moneyReturned ? { reversedMoneyReturned: 1 } : { notPaid: 1 }) });
    }
    expect(Object.fromEntries(Object.entries(seen).map(([k, [p, m]]) => [k, [p, m]]))).toEqual({
      member: ['member_withdrawal', true], loan: ['loan_disbursement', false], coop: ['coop_run', false], unidentified: ['unidentified', false],
      memberNoLedger: ['unidentified', false], memberUpperKey: ['unidentified', false], loanUpperKey: ['loan_disbursement', false],
    });
  });

  it('over the whole window, the definer\'s split equals payoutDisplay applied by the owner to every reversed row', async () => {
    const rows = (await inspect.query(
      `SELECT id, user_id, idempotency_key, ledger_txn_id, reference_type, reference_id FROM payouts WHERE status = 'reversed' AND created_at >= $1`,
      [since.toISOString()])).rows;
    let returned = 0; let notPaid = 0;
    for (const p of rows) {
      const m = payoutDisplay({ status: 'reversed', id: String(p.id), userId: p.user_id ?? null, idempotencyKey: String(p.idempotency_key),
        ledgerTxnId: p.ledger_txn_id ?? null, referenceType: p.reference_type ?? null, referenceId: p.reference_id ?? null }).moneyReturned;
      if (m) returned += 1; else notPaid += 1;
    }
    const o = await repo.payoutOutcomes(since);
    expect({ reversed: o.reversed, notPaid: o.notPaid }).toEqual({ reversed: returned, notPaid });
    expect(returned).toBeGreaterThanOrEqual(2);
    expect(notPaid).toBeGreaterThanOrEqual(8);
  });

  it('the dashboard tile reads the definer and each read is audited once (payout.status_counts_read), naming the operator and what was shown', async () => {
    const out = await svc.dashboard({ adminId: operator, ip: '10.0.0.24' }, 'INR');
    const want = await repo.payoutOutcomes(new Date(Date.now() - 86_400_000));
    expect(out.headline.payoutSuccess.counts).toEqual(want);
    expect(out.headline.payoutSuccess.counts.succeeded).toBeGreaterThanOrEqual(4);
    expect(out.headline.payoutSuccess.basis).toBe('computed');
    const a = (await inspect.query(
      `SELECT actor_user_id, tenant_id, entity_type, host(ip) AS ip, new_value FROM audit_log WHERE action = 'payout.status_counts_read' AND actor_user_id = $1`,
      [operator])).rows;
    expect(a).toHaveLength(1);
    expect(a[0]).toMatchObject({ actor_user_id: operator, tenant_id: null, entity_type: 'payout_status_counts', ip: '10.0.0.24',
      new_value: { view: 'dashboard.payout_success', windowHours: 24, tile: want } });
    expect(a[0].new_value.currencies).toEqual(expect.arrayContaining(['INR', 'USD']));
    await svc.dashboard({ adminId: operator, ip: '10.0.0.24' }, 'INR');
    expect((await inspect.query(`SELECT count(*)::int AS n FROM audit_log WHERE action = 'payout.status_counts_read' AND actor_user_id = $1`, [operator])).rows[0].n).toBe(2);
  });
});
