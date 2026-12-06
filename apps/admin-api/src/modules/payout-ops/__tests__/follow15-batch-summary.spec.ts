// apps/admin-api/src/modules/payout-ops/__tests__/follow15-batch-summary.spec.ts · PC-56 FOLLOW-15 R-2 (unit, mocked repository).
//
// The platform console's "awaiting checker" strip and held figure come from 0272's aggregate definer ONLY (PayoutOpsRepository.batchSummary
// → platform_payout_batch_summary()). The service groups its (tenant, currency) rows per tenant — pending_approval is "awaiting a checker in
// that organisation", open is "not yet submitted" — totals the held money per currency, and audits every read as an admin read
// (payout.batch_summary_read) naming the operator and the counts shown. The output carries no person, bank or note: only ids of tenants,
// counts, money and ages.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PayoutBatchesService, AdminActor } from '../services/payout-batches.service';
import type { BatchSummaryRow } from '../repositories/payout-ops.repository';

const actor: AdminActor = { adminId: '0b6f2f5e-5d1a-4c55-9e0c-6c0a5e7d1f01', permissions: new Set(['ledger.read']), ip: '10.0.0.7' };
const T1 = '11111111-1111-4111-8111-111111111111';
const T2 = '22222222-2222-4222-8222-222222222222';
const T3 = '33333333-3333-4333-8333-333333333333';

function harness(rows: BatchSummaryRow[]) {
  const repo = { batchSummary: jest.fn(async () => rows), listBatches: jest.fn(async () => []), scopeToTenant: jest.fn() };
  const audit = { log: jest.fn(async () => undefined) };
  const pool = { withTx: jest.fn(async (fn: (c: unknown) => unknown) => fn({})) };
  return { svc: new PayoutBatchesService(pool as never, repo as never, audit as never), repo, audit, pool };
}

const ROWS: BatchSummaryRow[] = [
  // T1 holds money in two currencies (one row per currency, the tenant's counts repeated)
  { tenantId: T1, open: 2, pendingApproval: 1, approved: 0, executing: 0, heldMinor: 17000n, currencyCode: 'INR', oldestPendingSeconds: 3600 },
  { tenantId: T1, open: 2, pendingApproval: 1, approved: 0, executing: 0, heldMinor: 500n, currencyCode: 'KES', oldestPendingSeconds: 3600 },
  // T2: an approved batch, nothing held (LEFT JOIN: no currency)
  { tenantId: T2, open: 0, pendingApproval: 0, approved: 1, executing: 1, heldMinor: 0n, currencyCode: null, oldestPendingSeconds: null },
  // T3: pending only
  { tenantId: T3, open: 0, pendingApproval: 2, approved: 0, executing: 0, heldMinor: 9000n, currencyCode: 'INR', oldestPendingSeconds: 60 },
];

describe('PC-56 FOLLOW-15 · R-2 the platform counts, it does not read', () => {
  it('groups per tenant: pending_approval awaits a checker, open is "not yet submitted"; held per tenant per currency, totalled per currency', async () => {
    const h = harness(ROWS);
    const s = await h.svc.summary(actor);
    expect(s.awaitingChecker).toEqual([
      { tenantId: T1, pendingApproval: 1, notYetSubmitted: 2, approved: 0, executing: 0, oldestPendingSeconds: 3600,
        held: [{ currencyCode: 'INR', heldMinor: '17000' }, { currencyCode: 'KES', heldMinor: '500' }] },
      { tenantId: T2, pendingApproval: 0, notYetSubmitted: 0, approved: 1, executing: 1, oldestPendingSeconds: null, held: [] },
      { tenantId: T3, pendingApproval: 2, notYetSubmitted: 0, approved: 0, executing: 0, oldestPendingSeconds: 60, held: [{ currencyCode: 'INR', heldMinor: '9000' }] },
    ]);
    expect(s.held).toEqual([{ currencyCode: 'INR', totalMinor: '26000' }, { currencyCode: 'KES', totalMinor: '500' }]);
  });

  it('every read is audited ONCE as an admin read, naming the operator and the counts it was shown — no tenant row, no person', async () => {
    const h = harness(ROWS);
    await h.svc.summary(actor);
    expect(h.audit.log).toHaveBeenCalledTimes(1);
    expect(h.audit.log).toHaveBeenCalledWith({ actorUserId: actor.adminId, action: 'payout.batch_summary_read', entityType: 'payout_batch_summary',
      entityId: null, newValue: { tenants: 3, pendingApproval: 3, notYetSubmitted: 2 }, ip: '10.0.0.7' });
  });

  it('the list carries the summary and audits it even with no tenant chosen (tenantRequired, no batch rows read)', async () => {
    const h = harness(ROWS);
    const r = await h.svc.list(actor, { limit: 25 });
    expect([r.tenantRequired, r.items, r.awaitingChecker.length, r.held.length]).toEqual([true, [], 3, 2]);
    expect(h.repo.listBatches).not.toHaveBeenCalled();
    expect(h.audit.log).toHaveBeenCalledTimes(1);
  });

  it('nothing in the summary names a person, a bank account or a note', async () => {
    const s = await harness(ROWS).svc.summary(actor);
    const keys = new Set<string>();
    const walk = (v: unknown) => { if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { keys.add(k); walk(x); } };
    walk(s);
    keys.delete('awaitingChecker');   // the strip's own name (a count of batches awaiting one), not a person
    for (const k of keys) expect([k, /payee|bank|user|maker|checker|prepared|decided|note|phone|name|vault|ifsc|account/i.test(k)]).toEqual([k, false]);
  });

  it('the repository reads ONLY the definer (no payout_batches / payouts SELECT across tenants for the strip)', () => {
    const src = readFileSync(resolve(__dirname, '../repositories/payout-ops.repository.ts'), 'utf8');
    const body = src.slice(src.indexOf('async batchSummary('), src.indexOf('async batchRequestedMinor('));
    expect(body).toContain('FROM platform_payout_batch_summary()');
    expect(body).not.toMatch(/FROM\s+payout_batches|FROM\s+payouts/);
    expect(src).not.toContain('async awaitingChecker(');
  });
});
