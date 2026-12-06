// modules/payments/__tests__/follow1a-payout-gates.spec.ts · PC-56 FOLLOW-1a · THE PAYOUT GATES (unit).
//
// WHAT WAS TRUE: a member's own withdrawal (requestPayout → claimQueued → execute) never read kv_bank_account_verified(), so it
// paid an account that never passed the ₹1 check or the name rule (survey_follow1 C-1 / F-1); and an approved batch was paid on
// the next 5-minute tick whatever its execute_at, then stayed `approved` forever (C-3 / F-2).
// WHAT THIS FILE PINS: the refusal by name before any debit; the re-check under the lock (refused → failed → reversed by the
// EXISTING reversal posting); the batch close rule; the cadence job's close step; and that the dead executors are gone.
// The database half (0257's trigger, the claim against a live schema) is proven in payout-execution.integration.spec (I1) and
// payout-batch.integration.spec (I2).
import * as fs from 'node:fs';
import * as path from 'node:path';
import { PayoutService } from '../services/payout.service';
import { PayoutBatchService } from '../services/payout-batch.service';
import { PayoutExecutionCadenceJob } from '../jobs/payout-execution.cadence-job';
import { Payout } from '../domain/payout.entity';
import { PayoutBatch } from '../domain/payout-batch.entity';
import { BankAccountNotVerifiedError, RoleKycRequiredError } from '../domain/payments.errors';
import { destinationVerdict, DESTINATION_REFUSED_FAILURE_CODE } from '../domain/payout-destination';
import { batchCloseVerdict, BATCH_ITEM_SETTLED_STATES } from '../domain/payout-approval';

const dto = { amountMinor: '10000', bankAccountId: 'b1', purpose: 'settlement' as const, currencyCode: 'INR' };

function harness(gate: { verified: boolean; active: boolean } | null, payout?: Payout) {
  const tx = { query: jest.fn(), tenantId: 't1', userId: 'u1' };
  const uow = { run: jest.fn((_t: string, fn: (tx: any) => any) => fn(tx)) };
  const outbox = { write: jest.fn(async () => undefined) };
  const idem = { remember: jest.fn((_k: string, _u: string, _n: string, fn: () => any) => fn()) };
  const metrics = { observe: jest.fn(), inc: jest.fn() };
  const wallet = { post: jest.fn(async () => ({ txnId: 'txn1' })) };
  const gateway = { createPayout: jest.fn(async () => ({ status: 'success', gatewayPayoutId: 'gw1' })) };
  const audit = { write: jest.fn(async () => undefined) };
  const repo = {
    callerRoleKyc: jest.fn(async () => [{ roleCode: 'farmer', kycStatus: 'verified', isActive: true }]),
    rolesForPurpose: jest.fn(async () => ['farmer']),
    bankAccountBelongsTo: jest.fn(async () => true),
    destinationGate: jest.fn(async () => gate),
    resolvePurposeId: jest.fn(async () => 'purpose1'),
    insertIdempotent: jest.fn(async () => ({ id: 'po1', replayed: false })),
    getForUpdate: jest.fn(async () => payout ?? null),
    fundAccountRef: jest.fn(async () => 'fa_1'),
    bankLast4: jest.fn(async () => '1234'),
    update: jest.fn(async () => undefined),
  };
  const svc = new PayoutService(uow as any, outbox as any, idem as any, metrics as any, wallet as any, gateway as any, audit as any, repo as any);
  return { svc, repo, wallet, gateway, outbox, audit, metrics };
}

const payoutIn = (status: 'queued' | 'processing') => Payout.rehydrate({
  id: 'po1', tenantId: 't1', userId: 'u1', bankAccountId: 'b1', purposeId: 'purpose1', referenceType: null, referenceId: null,
  amountMinor: 10000n, currencyCode: 'INR', status, priority: 100, providerCode: 'razorpayx', gatewayPayoutId: null,
  idempotencyKey: 'payout:po1', failureCode: null, failureReason: null, ledgerTxnId: 'txn0', batchId: null, createdAt: new Date(),
});

describe('FOLLOW-1a · the destination verdict (0255 rule + still active)', () => {
  it.each([
    [{ verified: true, active: true }, { allowed: true }],
    [{ verified: false, active: true }, { allowed: false, reason: 'not_verified' }],
    [{ verified: true, active: false }, { allowed: false, reason: 'inactive' }],
    [{ verified: false, active: false }, { allowed: false, reason: 'inactive' }],
    [null, { allowed: false, reason: 'missing' }],
  ])('%j → %j', (row, out) => { expect(destinationVerdict(row as any)).toEqual(out); });
});

describe('FOLLOW-1a · requestPayout refuses an unverified destination BY NAME, before any wallet call (D-1)', () => {
  it('not verified (no ₹1 check / name rule not passed / a UPI id) → BANK_ACCOUNT_NOT_VERIFIED, nothing reserved', async () => {
    const h = harness({ verified: false, active: true });
    const err = await h.svc.requestPayout('t1', 'u1', 'idem-1', dto).catch((e) => e);
    expect(err).toBeInstanceOf(BankAccountNotVerifiedError);
    expect(err).toMatchObject({ code: 'BANK_ACCOUNT_NOT_VERIFIED', httpStatus: 409, details: { bankAccountId: 'b1', reason: 'not_verified' } });
    expect(h.wallet.post).not.toHaveBeenCalled();
    expect(h.repo.insertIdempotent).not.toHaveBeenCalled();
    expect(h.outbox.write).not.toHaveBeenCalled();
    expect(h.audit.write).not.toHaveBeenCalled();
    expect(h.metrics.inc).toHaveBeenCalledWith('payments.payout.destination_refused', expect.objectContaining({ stage: 'request', reason: 'not_verified' }));
  });
  it('an erased / deleted account is refused as inactive even with its penny columns intact', async () => {
    const h = harness({ verified: true, active: false });
    await expect(h.svc.requestPayout('t1', 'u1', 'idem-2', dto)).rejects.toMatchObject({ code: 'BANK_ACCOUNT_NOT_VERIFIED', details: { reason: 'inactive' } });
    expect(h.wallet.post).not.toHaveBeenCalled();
  });
  it('the gate is read with the payout\'s own tenant and account, after ownership and before the debit', async () => {
    const h = harness({ verified: true, active: true });
    await expect(h.svc.requestPayout('t1', 'u1', 'idem-3', dto)).resolves.toMatchObject({ status: 'queued' });
    expect(h.repo.destinationGate).toHaveBeenCalledWith(expect.anything(), 't1', 'b1');
    const order = (m: jest.Mock) => m.mock.invocationCallOrder[0];
    expect(order(h.repo.bankAccountBelongsTo)).toBeLessThan(order(h.repo.destinationGate));
    expect(order(h.repo.destinationGate)).toBeLessThan(order(h.wallet.post as unknown as jest.Mock));
  });
  it('the role gate still speaks first (a refused role never reaches the destination read)', async () => {
    const h = harness({ verified: false, active: true });
    h.repo.callerRoleKyc.mockResolvedValueOnce([{ roleCode: 'farmer', kycStatus: 'pending', isActive: true }]);
    await expect(h.svc.requestPayout('t1', 'u1', 'idem-4', dto)).rejects.toBeInstanceOf(RoleKycRequiredError);
    expect(h.repo.destinationGate).not.toHaveBeenCalled();
  });
});

describe('FOLLOW-1a · execute re-checks under the lock (D-1)', () => {
  it('a CLAIMED payout whose account became unverified is refused to failed and REVERSED — the money goes back, the gateway is never called', async () => {
    const h = harness({ verified: false, active: true }, payoutIn('processing'));
    const out: any = await h.svc.execute('t1', 'po1');
    expect(out).toMatchObject({ payoutId: 'po1', status: 'reversed', refusedReason: 'not_verified' });
    expect(h.gateway.createPayout).not.toHaveBeenCalled();
    expect(h.repo.fundAccountRef).not.toHaveBeenCalled();
    // the EXISTING definitive-failure reversal: same txn type, same idempotency key, same two legs — no new posting shape
    expect(h.wallet.post).toHaveBeenCalledTimes(1);
    expect(h.wallet.post).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      txnType: 'payout', idempotencyKey: 'payout-reverse:po1', referenceType: 'payout', referenceId: 'po1',
      legs: [
        { account: expect.objectContaining({ kind: 'platform' }), amountMinor: -10000n },
        { account: expect.objectContaining({ kind: 'user', userId: 'u1' }), amountMinor: 10000n },
      ],
    }));
    const saved = (h.repo.update.mock.calls[0] as any[])[1] as Payout;
    expect(saved.toProps()).toMatchObject({ status: 'reversed', failureCode: DESTINATION_REFUSED_FAILURE_CODE });
    expect(h.outbox.write).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ eventType: 'payments.payout_failed' }));
    expect(h.audit.write).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ action: 'payout.reversed' }));
  });
  it('an erased (inactive) destination is refused the same way', async () => {
    const h = harness({ verified: true, active: false }, payoutIn('processing'));
    expect(await h.svc.execute('t1', 'po1')).toMatchObject({ status: 'reversed', refusedReason: 'inactive' });
    expect(h.gateway.createPayout).not.toHaveBeenCalled();
  });
  it('a still-QUEUED payout (never claimed) is left queued: no money moves either way, the reservation stays', async () => {
    const h = harness({ verified: false, active: true }, payoutIn('queued'));
    expect(await h.svc.execute('t1', 'po1')).toEqual({ skipped: true, status: 'queued', refusedReason: 'not_verified' });
    expect(h.wallet.post).not.toHaveBeenCalled();
    expect(h.gateway.createPayout).not.toHaveBeenCalled();
    expect(h.repo.update).not.toHaveBeenCalled();
  });
  it('a verified destination still disburses (the gate does not get in the way of a good account)', async () => {
    const h = harness({ verified: true, active: true }, payoutIn('processing'));
    expect(await h.svc.execute('t1', 'po1')).toMatchObject({ status: 'success' });
    expect(h.gateway.createPayout).toHaveBeenCalledTimes(1);
  });
});

describe('FOLLOW-1a · the batch close rule (D-4)', () => {
  const NOW = new Date('2026-12-05T06:00:00Z');
  const due = { status: 'approved', tenantId: 't1', executeAt: new Date('2026-12-05T05:00:00Z') };
  it('the settled states are exactly success, failed, reversed, cancelled (failed: the requeue edge clears batch_id)', () => {
    expect([...BATCH_ITEM_SETTLED_STATES].sort()).toEqual(['cancelled', 'failed', 'reversed', 'success']);
  });
  it('closes an approved, due batch whose payouts have all settled', () => {
    expect(batchCloseVerdict(due, ['success', 'reversed', 'failed', 'cancelled'], NOW)).toEqual({ close: true });
  });
  it('NEVER closes while a payout is still processing or queued', () => {
    expect(batchCloseVerdict(due, ['success', 'processing'], NOW)).toEqual({ close: false, reason: 'items_in_flight' });
    expect(batchCloseVerdict(due, ['queued'], NOW)).toEqual({ close: false, reason: 'items_in_flight' });
    expect(batchCloseVerdict({ ...due, status: 'executing' }, ['processing'], NOW)).toEqual({ close: false, reason: 'items_in_flight' });
  });
  it('an approved batch is not closed before its execute_at; NULL execute_at means as soon as approved', () => {
    expect(batchCloseVerdict({ ...due, executeAt: new Date('2026-12-05T07:00:00Z') }, [], NOW)).toEqual({ close: false, reason: 'not_due' });
    expect(batchCloseVerdict({ ...due, executeAt: null }, ['success'], NOW)).toEqual({ close: true });
  });
  it('only approved or executing batches close', () => {
    for (const s of ['pending_approval', 'rejected', 'expired', 'open', 'executed', 'failed']) {
      expect(batchCloseVerdict({ ...due, status: s }, ['success'], NOW)).toEqual({ close: false, reason: 'not_executable' });
    }
  });
  it('the entity walks approved → executing → executed and records what actually left', () => {
    const b = PayoutBatch.rehydrate({ id: 'b1', tenantId: 't1', batchType: 'settlement_run', totalMinor: 0n, count: 3, status: 'approved', executedAt: null, createdAt: NOW });
    b.close(7000n, NOW);
    expect(b.toProps()).toMatchObject({ status: 'executed', totalMinor: 7000n, count: 3, executedAt: NOW });
    const open = PayoutBatch.rehydrate({ ...b.toProps(), status: 'pending_approval', executedAt: null });
    expect(() => open.close(0n, NOW)).toThrow();
  });
});

describe('FOLLOW-1a · PayoutBatchService.closeFinished is bookkeeping on the DB clock', () => {
  const dbNow = new Date('2026-12-05T06:00:00Z');
  function svc(statuses: string[], status = 'approved') {
    const batch = PayoutBatch.rehydrate({ id: 'b1', tenantId: 't1', batchType: 'settlement_run', totalMinor: 0n, count: 2, status: status as any, executedAt: null, createdAt: dbNow });
    const repo = {
      closeCandidates: jest.fn(async () => ['b1']),
      lockForClose: jest.fn(async () => ({ batch, batchType: 'settlement_run', executeAt: new Date('2026-12-05T05:00:00Z'), dbNow })),
      itemsForClose: jest.fn(async () => ({ statuses, settledMinor: 5000n })),
      update: jest.fn(async () => undefined),
    };
    const publisher = { batchExecuted: jest.fn(async () => undefined) };
    const metrics = { inc: jest.fn(), observe: jest.fn() };
    const client = { query: jest.fn(async () => ({})), release: jest.fn() };
    const pool = { connect: jest.fn(async () => client) } as any;
    return { s: new PayoutBatchService(metrics as any, repo as any, publisher as any), repo, publisher, pool, batch };
  }
  it('closes a finished batch: update + batch_executed in the same transaction, executed_at = the DB clock', async () => {
    const h = svc(['success', 'reversed']);
    expect(await h.s.closeFinished(h.pool)).toEqual({ examined: 1, closed: 1, left: {} });
    expect(h.batch.toProps()).toMatchObject({ status: 'executed', totalMinor: 5000n, executedAt: dbNow });
    expect(h.repo.update).toHaveBeenCalledTimes(1);
    expect(h.publisher.batchExecuted).toHaveBeenCalledWith(expect.anything(), 't1', 'b1', 'settlement_run', 5000n, 2);
  });
  it('leaves a batch with a payout in flight exactly as it is', async () => {
    const h = svc(['success', 'processing']);
    expect(await h.s.closeFinished(h.pool)).toEqual({ examined: 1, closed: 0, left: { items_in_flight: 1 } });
    expect(h.batch.status).toBe('approved');
    expect(h.repo.update).not.toHaveBeenCalled();
    expect(h.publisher.batchExecuted).not.toHaveBeenCalled();
  });
});

describe('FOLLOW-1a · the cadence tick closes finished batches AFTER disbursing, and a close failure never fails the tick', () => {
  const pool = () => ({ connect: jest.fn(async () => ({ query: jest.fn(async () => ({})), release: jest.fn() })) }) as any;
  it('claim → execute → close, in that order', async () => {
    const repo: any = { claimQueued: jest.fn(async () => [{ id: 'p1', tenantId: 't1' }]) };
    const payouts: any = { execute: jest.fn(async () => ({ status: 'success' })) };
    const batches = { closeFinished: jest.fn(async () => ({ examined: 1, closed: 1, left: {} })) };
    await new PayoutExecutionCadenceJob(300_000, repo, payouts, 10, batches).run(pool());
    expect(batches.closeFinished).toHaveBeenCalledTimes(1);
    expect(payouts.execute.mock.invocationCallOrder[0]).toBeLessThan(batches.closeFinished.mock.invocationCallOrder[0]);
  });
  it('a close that throws is logged, not rethrown', async () => {
    const repo: any = { claimQueued: jest.fn(async () => []) };
    const batches = { closeFinished: jest.fn(async () => { throw new Error('lock timeout'); }) };
    await expect(new PayoutExecutionCadenceJob(300_000, repo, {} as any, 10, batches).run(pool())).resolves.toBeUndefined();
  });
});

describe('FOLLOW-1a · the code says what the wave claims', () => {
  const root = path.join(__dirname, '..');
  const read = (...p: string[]) => fs.readFileSync(path.join(root, ...p), 'utf8');
  const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  it('the claim pays a batch only at its execute_at (DB clock) and only to a destination that passed the ₹1 gate', () => {
    const repo = strip(read('repositories', 'payout.repository.ts'));
    const claim = repo.slice(repo.indexOf('async claimQueued('), repo.indexOf('async promoteToWageLane('));
    expect(claim).toContain(`b.status IN ('approved','executing')`);
    expect(claim).toContain('AND (b.execute_at IS NULL OR b.execute_at <= now())');
    expect(claim).toContain('AND kv_payout_destination_verified(p.bank_account_id)');
  });
  it('0257 carries both refusals on queued → processing, 23514, and never grants kv_relay anything on bank_accounts', () => {
    const sql = fs.readFileSync(path.join(root, '..', '..', '..', '..', '..', 'db', 'migrations', '0257_follow1a_payout_gates.sql'), 'utf8')
      .split('\n').filter((l) => !l.trimStart().startsWith('--')).join('\n');
    expect(sql).toMatch(/NEW\.status = 'processing' AND NOT kv_payout_destination_verified\(NEW\.bank_account_id\)/);
    expect(sql).toMatch(/NEW\.status = 'processing' AND batch_execute_at IS NOT NULL AND batch_execute_at > now\(\)/);
    expect((sql.match(/USING ERRCODE = 'check_violation'/g) ?? []).length).toBeGreaterThanOrEqual(5);
    expect(sql).not.toMatch(/GRANT[^;]*ON (TABLE )?bank_accounts[^;]*kv_relay/i);
  });
  it('the dead executors are gone (D-3): runBatch, RunBatchParams, claimQueuedIntoBatch, WagePriorityLaneJob, runApproved', () => {
    const svc = read('services', 'payout-batch.service.ts');
    const brepo = read('repositories', 'payout-batch.repository.ts');
    expect(strip(svc)).not.toMatch(/runBatch|RunBatchParams|runApproved|RunApproved/);
    expect(strip(brepo)).not.toMatch(/claimQueuedIntoBatch/);
    expect(fs.existsSync(path.join(root, 'jobs', 'wage-priority-lane.job.ts'))).toBe(false);
    // and the batch service no longer holds a PayoutService: it cannot move money, only close a run
    expect(strip(svc)).not.toMatch(/PayoutService\b|\.execute\(/);
  });
});
