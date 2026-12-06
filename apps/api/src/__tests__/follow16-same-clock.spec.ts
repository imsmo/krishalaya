// src/__tests__/follow16-same-clock.spec.ts · PC-56 FOLLOW-16 F15-1 — A RUN BATCH KEEPS THE SAME CLOCK (unit: the migration text, the
// service, the domain).
//   (1) 0273 adds exactly ONE grant (kv_app UPDATE (cut_off_at, execute_at) on payout_batches), no CHECK, no policy, and re-creates 0272's
//       trigger behind a body guard: the submit shape now demands the clock (both columns written once from NULL, cut-off <= execute,
//       cut-off still ahead), and the two columns are frozen for every other write;
//   (2) RunBatchService.submit computes the clock with the SAME function and the SAME tenant setting as PayoutApprovalService.prepare —
//       for one tenant and one instant the two windows are identical — and refuses a too-soon window before anything moves;
//   (3) the domain: an approved batch with that clock is not due before execute_at, and a pending one locks at its cut-off.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { RunBatchService } from '../modules/payments/services/run-batch.service';
import { PayoutApprovalService, payoutBatchWindow } from '../modules/payments/services/payout-approval.service';
import { approvalRefusal, executionVerdict, preflight, windowState } from '../modules/payments/domain/payout-approval';
import { SubmitRunBatchSchema } from '../modules/payments/dto/payout-approval.dto';

const REPO = resolve(__dirname, '../../../..');
const read = (rel: string) => readFileSync(resolve(REPO, rel), 'utf8');
const M0273 = read('db/migrations/0273_follow16_run_batch_same_clock.sql');
const SQL0273 = M0273.split('\n').filter((l) => !l.trimStart().startsWith('--')).join('\n');
const SQL0272 = read('db/migrations/0272_follow15_run_batch_owner_signs.sql').split('\n').filter((l) => !l.trimStart().startsWith('--')).join('\n');

const fnBody = (sql: string) => {
  const from = sql.indexOf('CREATE OR REPLACE FUNCTION assert_payout_batch_moves()');
  return sql.slice(from, sql.indexOf('\n$$;\n', from));
};

describe('PC-56 FOLLOW-16 · (1) 0273: one grant, the clock in the submit shape, the clock frozen otherwise', () => {
  it('the only GRANT is kv_app UPDATE (cut_off_at, execute_at); no CHECK, no policy, no BYPASSRLS, no REVOKE, no wallet object', () => {
    expect([...SQL0273.matchAll(/^\s*GRANT [^;]+;/gm)].map((m) => m[0].trim())).toEqual(['GRANT UPDATE (cut_off_at, execute_at) ON payout_batches TO kv_app;']);
    expect(SQL0273).not.toMatch(/\bCONSTRAINT\b|\bCREATE POLICY\b|\bALTER POLICY\b|\bBYPASSRLS\b|\bREVOKE\b|\bALTER TABLE\b/i);
    expect(SQL0273).not.toMatch(/ledger_|wallet_accounts|INSERT INTO|DELETE FROM/i);
    // the self-check pins kv_app's UPDATE columns exactly (0272's ten + the clock's two)
    expect(SQL0273).toContain("IF got IS DISTINCT FROM ARRAY['count', 'cut_off_at', 'decided_at', 'decided_by', 'decision_note', 'execute_at', 'items_total_minor',\n"
      + "                                'preflight', 'prepared_at', 'prepared_by', 'status', 'updated_at'] THEN");
  });

  it('the body guard asserts the live body is 0272\'s; the new body is 0272\'s plus exactly the clock lines', () => {
    expect(SQL0273).toContain("RAISE EXCEPTION '0273: assert_payout_batch_moves() is no longer 0272''s body");
    const before = fnBody(SQL0272).split('\n');
    const after = fnBody(SQL0273).split('\n');
    const added = after.filter((l) => !before.includes(l));
    const removed = before.filter((l) => !after.includes(l));
    // removed: the bare frozen line for the two columns, and the submit refusal's text (its code and tag unchanged)
    expect(removed.map((l) => l.trim())).toEqual([
      expect.stringContaining("RAISE EXCEPTION 'payout batch %: open -> pending_approval is the run-batch submit only"),
      'OR NEW.cut_off_at IS DISTINCT FROM OLD.cut_off_at OR NEW.execute_at IS DISTINCT FROM OLD.execute_at',
    ]);
    expect(added.map((l) => l.trim()).filter((l) => !l.startsWith('--'))).toEqual([
      'AND OLD.cut_off_at IS NULL AND OLD.execute_at IS NULL',
      'AND NEW.cut_off_at IS NOT NULL AND NEW.execute_at IS NOT NULL',
      'AND NEW.cut_off_at <= NEW.execute_at AND NEW.cut_off_at > now()',
      expect.stringMatching(/the clock|cut_off_at <= execute_at.*PAYOUT_BATCH_ILLEGAL_TRANSITION \(0272\)',$/),
      'OR ((NEW.cut_off_at IS DISTINCT FROM OLD.cut_off_at OR NEW.execute_at IS DISTINCT FROM OLD.execute_at) AND NOT submit)   -- 0273: the submit sets the clock, once',
    ]);
    // 0268's "never earlier (nor to NULL)" is kept verbatim, and still reads OLD first (NULL → a time is later, never earlier)
    expect(fnBody(SQL0273)).toContain('IF OLD.execute_at IS NOT NULL AND (NEW.execute_at IS NULL OR NEW.execute_at < OLD.execute_at) THEN');
    expect(fnBody(SQL0273)).toContain('PAYOUT_BATCH_EXECUTE_AT_EARLIER (0268)');
  });
});

describe('PC-56 FOLLOW-16 · (2) the submit takes the prepare path\'s clock: same function, same tenant setting', () => {
  const NOW = new Date('2026-12-06T10:00:00Z');
  const EXEC = new Date('2026-12-06T18:00:00Z');
  const BATCH = { id: 'b1', tenantId: 't1', batchType: 'loan_disbursement', status: 'open', preparedBy: null, itemsTotalMinor: 0n };

  function harness(setting: unknown) {
    const tx = { query: jest.fn() };
    const repo = {
      getForSubmit: jest.fn(async () => BATCH),
      isLiveMember: jest.fn(async () => true),
      submitRunBatch: jest.fn(async () => true),
      sumClaimed: jest.fn(async () => ({ sumMinor: 5000n, count: 1 })),
      setItemsTotal: jest.fn(async () => undefined),
      settingValue: jest.fn(async (_tx: unknown, _t: string, key: string) => (key === 'payouts.batch_cut_off_minutes' ? setting : null)),
      insertPending: jest.fn(async () => undefined),
      claimTenantQueuedIntoBatch: jest.fn(async () => []),
    };
    const uow = { run: jest.fn(async (_t: string, fn: (tx: unknown) => unknown) => fn(tx)) };
    const idem = { remember: jest.fn(async (_k: string, _u: string, _e: string, fn: () => unknown) => fn()) };
    const flags = { isEnabled: jest.fn(async () => true) };
    const audit = { write: jest.fn(async () => undefined) };
    const runs = new RunBatchService(uow as never, idem as never, repo as never, flags as never, audit as never);
    const prep = new PayoutApprovalService(uow as never, repo as never, {} as never);
    return { runs, prep, repo, audit };
  }

  it.each([[45, '2026-12-06T17:15:00.000Z'], ['90', '2026-12-06T16:30:00.000Z'], [null, '2026-12-06T17:30:00.000Z'], [-5, '2026-12-06T17:30:00.000Z']])(
    'setting %p: the run batch\'s cut_off_at / execute_at are exactly the prepared batch\'s for the same tenant and instant (%s)', async (setting, cut) => {
      const h = harness(setting);
      const r = await h.runs.submit('t1', 'u1', 'b1', 'k1', null, { executeAt: EXEC }, NOW);
      const p = await h.prep.prepare('t1', 'u2', { batchType: 'wage', executeAt: EXEC }, NOW);
      const submitted = (h.repo.submitRunBatch.mock.calls[0] as unknown[])[4];
      const prepared = (h.repo.insertPending.mock.calls[0] as unknown as [unknown, { cutOffAt: Date; executeAt: Date }])[1];
      expect(submitted).toEqual({ cutOffAt: prepared.cutOffAt, executeAt: prepared.executeAt });
      expect([r.cutOffAt, r.executeAt]).toEqual([p.cutOffAt, p.executeAt]);
      expect([r.cutOffAt, r.executeAt]).toEqual([cut, EXEC.toISOString()]);
      // the same function: payoutBatchWindow over the same repo
      expect(await payoutBatchWindow(h.repo as never, {} as never, 't1', EXEC, NOW)).toEqual(submitted);
      // the audit row carries the clock the maker named
      expect((h.audit.write.mock.calls[0] as unknown[])[1]).toMatchObject({ newValue: expect.objectContaining({ cutOffAt: cut, executeAt: EXEC.toISOString() }) });
    });

  it('a window whose cut-off has already passed → PAYOUT_BATCH_WINDOW_TOO_SOON (400), as for prepare; nothing moves, nothing is audited', async () => {
    const h = harness(30);
    const soon = new Date(NOW.getTime() + 20 * 60_000);
    await expect(h.runs.submit('t1', 'u1', 'b1', 'k1', null, { executeAt: soon }, NOW)).rejects.toMatchObject({ code: 'PAYOUT_BATCH_WINDOW_TOO_SOON', httpStatus: 400 });
    await expect(h.prep.prepare('t1', 'u2', { batchType: 'wage', executeAt: soon }, NOW)).rejects.toMatchObject({ code: 'PAYOUT_BATCH_WINDOW_TOO_SOON', httpStatus: 400 });
    expect([h.repo.submitRunBatch.mock.calls.length, h.repo.setItemsTotal.mock.calls.length, h.audit.write.mock.calls.length]).toEqual([0, 0, 0]);
  });

  it('the body: executeAt is required, ISO with an offset — the prepare body\'s own field; nothing else is accepted', () => {
    expect(SubmitRunBatchSchema.safeParse({}).success).toBe(false);
    expect(SubmitRunBatchSchema.safeParse({ executeAt: '2026-12-06 18:00' }).success).toBe(false);
    expect(SubmitRunBatchSchema.safeParse({ executeAt: '2026-12-06T18:00:00+05:30' }).success).toBe(true);
    expect(SubmitRunBatchSchema.safeParse({ executeAt: '2026-12-06T18:00:00Z', cutOffAt: '2026-12-06T17:00:00Z' }).success).toBe(false);
  });
});

describe('PC-56 FOLLOW-16 · (3) approval never means "pay now"', () => {
  const cutOffAt = new Date('2026-12-06T17:30:00Z'); const executeAt = new Date('2026-12-06T18:00:00Z');
  it('approved with the clock: not_due until execute_at, executable from it', () => {
    const b = { status: 'approved', tenantId: 't1', executeAt };
    expect(executionVerdict(b, new Date('2026-12-06T17:59:59Z'), true)).toEqual({ kind: 'refuse', reason: 'not_due' });
    expect(executionVerdict(b, executeAt, true)).toEqual({ kind: 'execute', basis: 'approved' });
    // what F15-1 closes: with execute_at NULL the same approved batch was due at once
    expect(executionVerdict({ ...b, executeAt: null }, new Date('2026-12-06T10:00:00Z'), true)).toEqual({ kind: 'execute', basis: 'approved' });
  });
  it('pending with the clock: approvable before the cut-off, LOCKED after it (as every prepared batch)', () => {
    const b = { id: 'b1', tenantId: 't1', status: 'pending_approval', preparedBy: 'A', decidedBy: null, itemsTotalMinor: 100n, checkerThresholdMinor: null, cutOffAt, executeAt };
    const pre = preflight({ itemCount: 1, itemsTotalMinor: 100n, kycVerifiedCount: 1, serverSumMinor: 100n, availableMinor: 1000n, frozenPayeeCount: 0 });
    expect(approvalRefusal(b, 'B', new Date('2026-12-06T17:00:00Z'), pre)).toBeNull();
    expect(approvalRefusal(b, 'B', new Date('2026-12-06T17:31:00Z'), pre)).toBe('PAYOUT_BATCH_LOCKED');
    expect(windowState(b, new Date('2026-12-06T18:00:00Z'))).toBe('due');
  });
});
