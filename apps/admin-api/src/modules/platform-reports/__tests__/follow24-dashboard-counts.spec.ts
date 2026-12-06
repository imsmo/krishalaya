// apps/admin-api/src/modules/platform-reports/__tests__/follow24-dashboard-counts.spec.ts · PC-56 FOLLOW-24 D-1 (F23-4) — unit, no database.
//
// MONEY-ADJACENT (Law 9): a read. Pins:
//   • migration 0279: one SECURITY DEFINER, search_path pinned, REVOKE ALL FROM PUBLIC, EXECUTE to kv_admin ONLY, a DO-block that asserts the
//     grants and the exact, PII-free signature;
//   • its producer CASE mirrors apps/api `producerOf` branch for branch (same order, same key patterns, same column checks), and its
//     money-returned side is exactly the member withdrawal — `displayForKnownProducer`'s rule;
//   • the dashboard tile reads the definer (never the raw table), adds counts across currencies, and audits each read once.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { displayForKnownProducer, PayoutProducer } from '../../payout-ops/domain/payout-display';
import { outcomesFromStatusCounts, PayoutStatusCountsRow } from '../domain/dashboard-figures';
import { ReportsPlaneRepository } from '../repositories/reports-plane.repository';
import { PlatformDashboardService } from '../services/platform-dashboard.service';

const REPO = resolve(__dirname, '../../../../../..');
const MIG = readFileSync(resolve(REPO, 'db/migrations/0279_follow24_platform_payout_status_counts.sql'), 'utf8');
const SQL = MIG.split('\n').filter((l) => !l.trimStart().startsWith('--')).join('\n');   // statements only, the header's prose removed
const API_RULE = readFileSync(resolve(REPO, 'apps/api/src/modules/payments/domain/payout-settlement.ts'), 'utf8');
const REPO_SRC = readFileSync(resolve(__dirname, '../repositories/reports-plane.repository.ts'), 'utf8');
const FN = 'platform_payout_status_counts(timestamptz)';

describe('PC-56 FOLLOW-24 D-1 · migration 0279 is the house definer pattern', () => {
  it('one STABLE STRICT SECURITY DEFINER with search_path pinned; PUBLIC revoked; EXECUTE granted to kv_admin and nobody else', () => {
    expect(SQL).toContain('CREATE OR REPLACE FUNCTION platform_payout_status_counts(p_since timestamptz)');
    expect(SQL).toContain('LANGUAGE sql STABLE STRICT SECURITY DEFINER SET search_path = public, pg_temp AS $$');
    expect(SQL).toContain(`REVOKE ALL ON FUNCTION ${FN} FROM PUBLIC;`);
    expect(SQL.match(/^\s*GRANT .*$/gm)).toEqual([`GRANT EXECUTE ON FUNCTION ${FN} TO kv_admin;`]);
    expect(SQL.match(/CREATE (OR REPLACE )?FUNCTION/g)).toHaveLength(1);
    // nothing else on a money table: no table grant, no policy, no DDL on payouts, no write
    expect(SQL).not.toMatch(/CREATE POLICY|ALTER (TABLE|ROLE|FUNCTION)|INSERT INTO|UPDATE (public\.)?payouts|DELETE FROM|ON TABLE|ON (public\.)?payouts\b/);
  });

  it('the DO-block asserts the grants (PUBLIC cannot, kv_admin can, no other app role can) and the exact signature, with a PII screen', () => {
    const block = SQL.slice(SQL.indexOf('DO $$'));
    expect(block).toContain(`has_function_privilege('public', fn, 'EXECUTE')`);
    expect(block).toContain(`NOT has_function_privilege('kv_admin', fn, 'EXECUTE')`);
    expect(block).toContain(`ARRAY['kv_app', 'kv_relay', 'kv_wallet', 'kv_readonly', 'kv_partner', 'kv_gov', 'kv_ingest']`);
    expect(block).toContain(`ARRAY['p_since:i:timestamp with time zone', 'currency_code:t:character', 'queued:t:bigint',`);
    expect(block).toContain(`'reversed_money_returned:t:bigint', 'not_paid:t:bigint']`);
    expect(block).toContain(`(tenant|user|payee|bank|account|vault|phone|name|amount|minor|key|ledger|reference)`);
    expect(block).toContain(`AND proconfig @> ARRAY['search_path=public, pg_temp']`);
  });

  it('RETURNS TABLE names exactly the eight count columns — no tenant, person, bank or amount', () => {
    const ret = /RETURNS TABLE \(([\s\S]*?)\)\nLANGUAGE/.exec(SQL)![1];
    const cols = ret.split(',').map((c) => c.trim().split(/\s+/)[0]);
    expect(cols).toEqual(['currency_code', 'queued', 'processing', 'success', 'failed', 'cancelled', 'reversed_money_returned', 'not_paid']);
    for (const c of cols) expect(c).not.toMatch(/tenant|user|payee|bank|account|amount|minor/);
  });
});

describe('PC-56 FOLLOW-24 D-1 · the SQL producer CASE mirrors apps/api producerOf', () => {
  const body = SQL.slice(SQL.indexOf('CASE'), SQL.indexOf('END AS producer'));
  const apiFn = API_RULE.slice(API_RULE.indexOf('export function producerOf('), API_RULE.indexOf('\n}\n', API_RULE.indexOf('export function producerOf(')));
  const UUID = /const UUID = '([^']+)';/.exec(API_RULE)![1];
  const sqlKeys = [...body.matchAll(/idempotency_key ~\* '([^']+)'/g)].map((m) => m[1]);

  it('the same four producers, in the same order', () => {
    const order = (s: string) => ['member_withdrawal', 'loan_disbursement', 'coop_run', 'unidentified'].map((p) => s.indexOf(`'${p}'`));
    for (const o of [order(body + "ELSE 'unidentified'"), order(apiFn)]) {
      expect(o.every((i) => i >= 0)).toBe(true);
      expect([...o].sort((a, b) => a - b)).toEqual(o);
    }
  });

  it('member withdrawal: the key is payout:<id>, the ledger leg exists and the user exists — the api\'s three checks, nothing else', () => {
    expect(apiFn).toContain("if (p.idempotencyKey === `payout:${p.id}` && p.ledgerTxnId !== null && !!p.userId) return 'member_withdrawal';");
    expect(body).toContain("WHEN p.idempotency_key = 'payout:' || p.id::text AND p.ledger_txn_id IS NOT NULL AND p.user_id IS NOT NULL\n               THEN 'member_withdrawal'");
  });

  it('the loan and co-op key patterns are the api\'s LOAN_KEY / COOP_KEY (case-insensitive), over a set of keys', () => {
    expect(sqlKeys).toEqual([`^loan-disb:${UUID}:${UUID}$`, `^coop-run:${UUID}:${UUID}$`]);
    expect(API_RULE).toContain("const LOAN_KEY = new RegExp(`^loan-disb:(${UUID}):(${UUID})$`, 'i');");
    expect(API_RULE).toContain("const COOP_KEY = new RegExp(`^coop-run:(${UUID}):(${UUID})$`, 'i');");
    const api = [new RegExp(`^loan-disb:(${UUID}):(${UUID})$`, 'i'), new RegExp(`^coop-run:(${UUID}):(${UUID})$`, 'i')];
    const a = randomUUID(); const b = randomUUID();
    const keys = [`loan-disb:${a}:${b}`, `LOAN-DISB:${a.toUpperCase()}:${b}`, `loan-disb:${a}:${b}:x`, `loan-disb:${a}`, `xloan-disb:${a}:${b}`,
      `coop-run:${a}:${b}`, `Coop-Run:${a}:${b.toUpperCase()}`, `coop-run:${a}:${b} `, `payout:${a}`, `coop-run:${a.slice(1)}:${b}`];
    sqlKeys.forEach((k, i) => { for (const key of keys) expect([key, new RegExp(k, 'i').test(key)]).toEqual([key, api[i].test(key)]); });
  });

  it('loan: reference_type loan_application and the SECOND uuid equals reference_id; co-op: coop_payout_run, the FIRST equals reference_id and the SECOND the user', () => {
    expect(apiFn).toContain("if (loan && p.referenceType === 'loan_application' && same(p.referenceId, loan[2])) return 'loan_disbursement';");
    expect(body).toContain("AND p.reference_type = 'loan_application' AND lower(split_part(p.idempotency_key, ':', 3)) = p.reference_id::text");
    expect(apiFn).toContain("if (coop && p.referenceType === 'coop_payout_run' && same(p.referenceId, coop[1]) && same(p.userId, coop[2])) return 'coop_run';");
    expect(body).toContain("AND p.reference_type = 'coop_payout_run' AND lower(split_part(p.idempotency_key, ':', 2)) = p.reference_id::text");
    expect(body).toContain("AND lower(split_part(p.idempotency_key, ':', 3)) = p.user_id::text");
  });

  it('money returned is the member withdrawal alone (displayForKnownProducer), and every other reversed payout is not paid', () => {
    const producers: PayoutProducer[] = ['member_withdrawal', 'loan_disbursement', 'coop_run', 'unidentified'];
    expect(producers.filter((p) => displayForKnownProducer(p, 'reversed').moneyReturned)).toEqual(['member_withdrawal']);
    expect(SQL).toContain("count(*) FILTER (WHERE c.status = 'reversed' AND c.producer = 'member_withdrawal')      AS reversed_money_returned");
    expect(SQL).toContain("count(*) FILTER (WHERE c.status = 'reversed' AND c.producer <> 'member_withdrawal')     AS not_paid");
  });
});

describe('PC-56 FOLLOW-24 D-1 · the tile reads the definer, adds counts across currencies and audits each read', () => {
  const row = (o: Partial<PayoutStatusCountsRow>): PayoutStatusCountsRow =>
    ({ currencyCode: 'INR', queued: 0, processing: 0, success: 0, failed: 0, cancelled: 0, reversedMoneyReturned: 0, notPaid: 0, ...o });

  it('outcomesFromStatusCounts: pending = queued + processing; reversed = money returned; currencies add (counts, never money)', () => {
    expect(outcomesFromStatusCounts([])).toEqual({ succeeded: 0, failed: 0, pending: 0, reversed: 0, notPaid: 0, cancelled: 0 });
    expect(outcomesFromStatusCounts([
      row({ queued: 2, processing: 1, success: 7, failed: 1, cancelled: 3, reversedMoneyReturned: 1, notPaid: 2 }),
      row({ currencyCode: 'USD', success: 1, notPaid: 1 }),
    ])).toEqual({ succeeded: 8, failed: 1, pending: 3, reversed: 1, notPaid: 3, cancelled: 3 });
  });

  it('the repository reads platform_payout_status_counts($1) and never the payouts table', async () => {
    const q = jest.fn().mockResolvedValue({ rows: [{ currency_code: 'INR ', queued: '1', processing: '0', success: '5', failed: '1', cancelled: '0',
      reversed_money_returned: '2', not_paid: '3' }] });
    const repo = new ReportsPlaneRepository({ query: q } as never);
    const since = new Date('2026-12-05T10:00:00Z');
    expect(await repo.payoutStatusCounts(since)).toEqual([row({ queued: 1, success: 5, failed: 1, reversedMoneyReturned: 2, notPaid: 3 })]);
    expect(q).toHaveBeenCalledTimes(1);
    expect(q.mock.calls[0][0]).toMatch(/FROM platform_payout_status_counts\(\$1::timestamptz\)/);
    expect(q.mock.calls[0][1]).toEqual([since.toISOString()]);
    expect(REPO_SRC).not.toMatch(/FROM\s+payouts\b/);
    expect(REPO_SRC).not.toContain("from '../../payout-ops/domain/payout-display'");
  });

  it('dashboard(): one definer read over the last 24 h, the counts on the tile, and ONE audit row naming the operator, the IP and what was shown', async () => {
    const now = new Date('2026-12-06T12:00:00Z');
    const reads = { revenueRollup: jest.fn().mockResolvedValue({ mrrMinor: '0', activeSubscriptions: 0 }),
      tenantStatusCounts: jest.fn().mockResolvedValue({ byStatus: {}, total: 0, activeTotal: 0 }), customSeries: jest.fn().mockResolvedValue([]) };
    const repo = { gmvMinorFor: jest.fn().mockResolvedValue(0n), orderCount: jest.fn().mockResolvedValue(0),
      payoutStatusCounts: jest.fn().mockResolvedValue([row({ success: 9, failed: 1, reversedMoneyReturned: 1, notPaid: 2 }), row({ currencyCode: 'USD', success: 1 })]),
      payoutOutcomes: jest.fn() };
    const audit = { log: jest.fn().mockResolvedValue(undefined) };
    const svc = new PlatformDashboardService(reads as never, repo as never, audit as never);
    const operator = randomUUID();
    const out = await svc.dashboard({ adminId: operator, ip: '10.0.0.24' }, 'INR', now);
    expect(repo.payoutStatusCounts).toHaveBeenCalledTimes(1);
    expect(repo.payoutStatusCounts).toHaveBeenCalledWith(new Date(now.getTime() - 86_400_000));
    expect(repo.payoutOutcomes).not.toHaveBeenCalled();
    const tile = { succeeded: 10, failed: 1, pending: 0, reversed: 1, notPaid: 2, cancelled: 0 };
    expect(out.headline.payoutSuccess.counts).toEqual(tile);
    expect(out.headline.payoutSuccess.value).toBe('9090');
    expect(audit.log).toHaveBeenCalledTimes(1);
    expect(audit.log).toHaveBeenCalledWith({ actorUserId: operator, action: 'payout.status_counts_read', entityType: 'payout_status_counts', entityId: null,
      newValue: { view: 'dashboard.payout_success', windowHours: 24, currencies: ['INR', 'USD'], tile }, ip: '10.0.0.24' });
  });

  it('the controller passes the operator from the token and the IP (never the body)', () => {
    const ctl = readFileSync(resolve(__dirname, '../platform-reports.controller.ts'), 'utf8');
    expect(ctl).toContain('this.dashboard.dashboard({ adminId: a.userId, ip: a.ip ?? null }, q.currency)');
  });
});
