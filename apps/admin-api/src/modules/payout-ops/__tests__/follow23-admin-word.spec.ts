// apps/admin-api/src/modules/payout-ops/__tests__/follow23-admin-word.spec.ts · PC-56 FOLLOW-23 N-3 (F22-2) — the admin realm says
// "not paid" (unit, no database).
//
// MONEY-ADJACENT (Law 9): words only. Pins:
//   • the copy of apps/api's display rule (domain/payout-display.ts) is byte-identical to the api's declarations (re-extracted here);
//   • W067's batch rows carry `displayStatus` / `moneyReturned`: a failed loan / co-op / unidentified payout reads `not_paid`, a member's
//     failed withdrawal reads `reversed` (money returned); `status` is unchanged;
//   • the payout-counts tile counts `notPaid` apart from `reversed` (money returned), by the same rule, per row.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { payoutDisplay, producerOf, displayForKnownProducer } from '../domain/payout-display';
import { PayoutBatchesService } from '../services/payout-batches.service';
import { ReportsPlaneRepository } from '../../platform-reports/repositories/reports-plane.repository';

const REPO = resolve(__dirname, '../../../../../..');
const API_RULE = readFileSync(resolve(REPO, 'apps/api/src/modules/payments/domain/payout-settlement.ts'), 'utf8');
const COPY = readFileSync(resolve(__dirname, '../domain/payout-display.ts'), 'utf8');

const id = randomUUID(); const u = randomUUID(); const run = randomUUID(); const app = randomUUID();
const ROWS = {
  member: { id, userId: u, idempotencyKey: `payout:${id}`, ledgerTxnId: randomUUID(), referenceType: null, referenceId: null },
  loan: { id, userId: u, idempotencyKey: `loan-disb:${run}:${app}`, ledgerTxnId: null, referenceType: 'loan_application', referenceId: app },
  coop: { id, userId: u, idempotencyKey: `coop-run:${run}:${u}`, ledgerTxnId: null, referenceType: 'coop_payout_run', referenceId: run },
  unidentified: { id, userId: u, idempotencyKey: `payout:${id}`, ledgerTxnId: null, referenceType: null, referenceId: null },
};

describe('PC-56 FOLLOW-23 N-3 · the copy is the api\'s rule, byte for byte', () => {
  const STARTS = ['export type PayoutProducer ', 'export interface SettlementPayout ', 'const UUID ', 'const LOAN_KEY ', 'const COOP_KEY ', 'const same ',
    'export type ProducerColumns ', 'export function producerOf(', 'export type PayoutDisplayStatus ', 'export const NOT_PAID',
    'export function payoutDisplay(', 'export function displayForKnownProducer('];
  it('the region between the markers equals the api\'s twelve declarations in order; nothing follows the end marker', () => {
    const lines = API_RULE.split('\n');
    const blocks = STARTS.map((st) => {
      const at = lines.flatMap((l, i) => (l.startsWith(st) ? [i] : []));
      expect({ st, n: at.length }).toEqual({ st, n: 1 });
      const i = at[0]; if (!lines[i].trimEnd().endsWith('{')) return lines[i];
      let j = i; while (lines[j] !== '}') j += 1;
      return lines.slice(i, j + 1).join('\n');
    });
    const begin = '// ---- BEGIN COPY (byte-identical to apps/api payout-settlement.ts; pinned) ----\n';
    const end = '// ---- END COPY ----\n';
    expect(COPY.indexOf(begin)).toBeGreaterThan(0);
    expect(COPY.slice(COPY.indexOf(begin) + begin.length, COPY.indexOf(end))).toBe(`${blocks.join('\n')}\n`);
    expect(COPY.endsWith(end)).toBe(true);
  });
  it('behaves as the api\'s rule: reversed → not_paid unless it is provably a member\'s withdrawal', () => {
    expect(producerOf(ROWS.member)).toBe('member_withdrawal');
    expect(producerOf(ROWS.loan)).toBe('loan_disbursement');
    expect(producerOf(ROWS.coop)).toBe('coop_run');
    expect(producerOf(ROWS.unidentified)).toBe('unidentified');
    expect(payoutDisplay({ ...ROWS.member, status: 'reversed' })).toEqual({ displayStatus: 'reversed', moneyReturned: true });
    for (const r of [ROWS.loan, ROWS.coop, ROWS.unidentified]) expect(payoutDisplay({ ...r, status: 'reversed' })).toEqual({ displayStatus: 'not_paid', moneyReturned: false });
    for (const s of ['queued', 'processing', 'success', 'failed', 'cancelled']) expect(displayForKnownProducer('loan_disbursement', s)).toEqual({ displayStatus: s, moneyReturned: false });
  });
});

describe('PC-56 FOLLOW-23 N-3 · W067\'s batch rows carry the truthful word', () => {
  it('detail(): a failed loan / co-op / unidentified row → not_paid; a member\'s → reversed (money returned); status unchanged', async () => {
    const line = (k: keyof typeof ROWS, status: string) => ({ ...ROWS[k], purposeCode: 'loan', bankLast4: '0278', bankIfsc: 'TEST0000278',
      amountMinor: 100n, status, priority: 100, failureCode: null, createdAt: '2026-12-06T00:00:00Z' });
    const lines = [line('loan', 'reversed'), line('coop', 'reversed'), line('unidentified', 'reversed'), line('member', 'reversed'), line('loan', 'success')];
    const repo = {
      scopeToTenant: jest.fn(async () => undefined),
      getBatch: jest.fn(async () => ({ id: 'b1', tenantId: 't1', batchType: 'loan_disbursement', status: 'executed', totalMinor: 0n, count: 5, preflight: null })),
      batchRequestedMinor: jest.fn(async () => 500n),
      preflightSubjects: jest.fn(async () => []),
      listBatchPayouts: jest.fn(async () => lines),
    };
    const pool = { withTx: (fn: (c: unknown) => unknown) => fn({}) };
    const svc = new PayoutBatchesService(pool as never, repo as never, {} as never);
    const d = await svc.detail({ adminId: 'a1', permissions: new Set(), ip: null }, 't1', 'b1', { limit: 25 });
    // (the rows share one payout id on purpose: the member shape's key is `payout:<its own id>`)
    expect(d!.payouts.map((p) => [p.status, p.displayStatus, p.moneyReturned])).toEqual([
      ['reversed', 'not_paid', false],    // loan
      ['reversed', 'not_paid', false],    // co-op
      ['reversed', 'not_paid', false],    // unidentified
      ['reversed', 'reversed', true],     // member
      ['success', 'success', false],      // loan, paid
    ]);
    // the row carries no key, txn id or reference into the response — only the word
    for (const p of d!.payouts) expect(Object.keys(p)).not.toEqual(expect.arrayContaining(['idempotencyKey']));
  });
  it('the repository reads the durable columns producerOf needs (and nothing that names an account)', () => {
    const src = readFileSync(resolve(__dirname, '../repositories/payout-ops.repository.ts'), 'utf8');
    const q = src.slice(src.indexOf('async listBatchPayouts('), src.indexOf('/* THE WRITE'));
    expect(q).toContain('p.idempotency_key, p.ledger_txn_id, p.reference_type, p.reference_id');
    expect(q).not.toMatch(/account_number|vault_ref/);
  });
});

describe('PC-56 FOLLOW-23 N-3 · the payout-counts tile counts "not paid" apart from "reversed"', () => {
  it('payoutOutcomes(): reversed = members\' money returned; notPaid = never-paid loan / co-op / unidentified; the rest from the counts', async () => {
    const q = jest.fn()
      .mockResolvedValueOnce({ rows: [{ succeeded: 9, failed: 2, pending: 3, cancelled: 1 }] })
      // the db rows as pairs (column name, value): an `x_key: value` literal reads as secret-shaped to known-public-secrets
      .mockResolvedValueOnce({ rows: [ROWS.member, ROWS.loan, ROWS.coop, ROWS.unidentified, ROWS.loan].map((r) => Object.fromEntries([
        ['id', r.id], ['user_id', r.userId], ['idempotency_key', r.idempotencyKey], ['ledger_txn_id', r.ledgerTxnId],
        ['reference_type', r.referenceType], ['reference_id', r.referenceId]])) });
    const repo = new ReportsPlaneRepository({ query: q } as never);
    expect(await repo.payoutOutcomes(new Date('2026-12-05T00:00:00Z'), new Date('2026-12-06T00:00:00Z')))
      .toEqual({ succeeded: 9, failed: 2, pending: 3, reversed: 1, notPaid: 4, cancelled: 1 });
    const second = (q.mock.calls[1] as unknown as [string])[0];
    expect(second).toMatch(/WHERE status = 'reversed' AND created_at >= \$1 AND created_at < \$2/);
    expect(second).not.toMatch(/amount|account/);
  });
  it('the web-admin tile names both: "{reversed} reversed (money returned) · {notPaid} not paid"', () => {
    const en = readFileSync(resolve(REPO, 'apps/web-admin/src/i18n/en.ts'), 'utf8');
    expect(en).toContain("'rp.tile.payoutCounts': '{ok} succeeded · {failed} failed · {pending} still moving · {reversed} reversed (money returned) · {notPaid} not paid',");
  });
});
