// apps/admin-api/src/modules/payout-ops/__tests__/follow16-awaiting-tile.spec.ts · PC-56 FOLLOW-16 F15-3 (unit, mocked repository).
//
// W062's "Awaiting payout" tile on the settlement board now comes from 0272's aggregate definer ONLY (PayoutOpsRepository.batchSummary →
// platform_payout_batch_summary()), never from a raw cross-tenant read of payouts ⋈ payout_batches (which FORCE RLS showed kv_admin as 0).
// The tile is Σ held over every tenant, its note the number of batches holding it; two currencies are never added (mixed_currency); and
// every read writes ONE admin-read audit row (payout.batch_summary_read, view settlement.awaiting_payout) naming the operator.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { SettlementOversightService } from '../services/settlement-oversight.service';
import { awaitingFromSummary } from '../domain/settlement-cycle';
import type { AdminActor } from '../services/payout-batches.service';
import type { BatchSummaryRow } from '../repositories/payout-ops.repository';

const actor: AdminActor = { adminId: '0b6f2f5e-5d1a-4c55-9e0c-6c0a5e7d1f16', permissions: new Set(['settlement.read']), ip: '10.0.0.16' };
const T1 = '11111111-1111-4111-8111-111111111111';
const T2 = '22222222-2222-4222-8222-222222222222';
const T3 = '33333333-3333-4333-8333-333333333333';
const row = (tenantId: string, open: number, pendingApproval: number, heldMinor: bigint, currencyCode: string | null): BatchSummaryRow =>
  ({ tenantId, open, pendingApproval, approved: 0, executing: 0, heldMinor, currencyCode, oldestPendingSeconds: null });

const ROWS: BatchSummaryRow[] = [row(T1, 2, 1, 17000n, 'INR'), row(T2, 0, 0, 0n, null), row(T3, 0, 2, 9000n, 'INR')];

function harness(rows: BatchSummaryRow[]) {
  const repo = {
    batchSummary: jest.fn(async () => rows),
    latestRun: jest.fn(async () => null), periodTotals: jest.fn(), listStatements: jest.fn(async () => []),
  };
  const audit = { log: jest.fn(async () => undefined) };
  return { svc: new SettlementOversightService({} as never, repo as never, audit as never), repo, audit };
}

describe('PC-56 FOLLOW-16 · F15-3 the awaiting-payout tile counts through the aggregate', () => {
  it('Σ held over every tenant (one currency) — the note is the batches holding it, each tenant counted once', () => {
    expect(awaitingFromSummary(ROWS)).toEqual({ known: true, minor: 26000n, note: '5' });
    // a tenant's counts repeat per currency row: counted once
    expect(awaitingFromSummary([row(T1, 1, 1, 100n, 'INR'), row(T1, 1, 1, 0n, null)])).toEqual({ known: true, minor: 100n, note: '2' });
  });

  it('nothing in flight is a KNOWN zero (the definer answered); two currencies are never added — mixed_currency', () => {
    expect(awaitingFromSummary([])).toEqual({ known: true, minor: 0n, note: '0' });
    expect(awaitingFromSummary([row(T1, 1, 0, 500n, 'INR'), row(T1, 1, 0, 700n, 'KES')])).toEqual({ known: false, reason: 'mixed_currency' });
  });

  it('the board\'s tile is the aggregate\'s figure, read once, and the read is audited ONCE naming the operator and what was shown', async () => {
    const h = harness(ROWS);
    const b = await h.svc.board(actor, { limit: 25 });
    expect(b.tiles.awaitingPayout).toEqual({ known: true, minor: '26000', note: '5' });
    expect(h.repo.batchSummary).toHaveBeenCalledTimes(1);
    expect(h.audit.log).toHaveBeenCalledTimes(1);
    expect(h.audit.log).toHaveBeenCalledWith({ actorUserId: actor.adminId, action: 'payout.batch_summary_read', entityType: 'payout_batch_summary',
      entityId: null, newValue: { view: 'settlement.awaiting_payout', tenants: 3, pendingApproval: 3, notYetSubmitted: 2, tile: { minor: '26000', batches: '5' } },
      ip: '10.0.0.16' });
  });

  it('the service and the repository no longer read the raw tables for the tile (no awaitingApprovalTotal, no payouts ⋈ payout_batches)', () => {
    const dir = resolve(__dirname, '..');
    const svc = readFileSync(resolve(dir, 'services/settlement-oversight.service.ts'), 'utf8');
    const repo = readFileSync(resolve(dir, 'repositories/payout-ops.repository.ts'), 'utf8');
    expect(svc).not.toMatch(/awaitingApprovalTotal\(|FROM payouts|JOIN payout_batches/);
    expect(repo).not.toMatch(/async awaitingApprovalTotal\(/);
    expect(svc).toContain('this.repo.batchSummary()');
  });
});
