// src/__tests__/follow21-settlement-legs.spec.ts · PC-56 FOLLOW-21 — EVERY SETTLEMENT LEG MIRRORS ITS RESERVATION (unit).
//
// MONEY TERRITORY (Law 9). Pins, with no database and no network:
//   (1) the producer is recognised from durable columns only — each producer's key shape is READ from its own source, and reference_type
//       alone never decides (a member's withdrawal carries a caller-chosen reference_type);
//   (2) `settlementLegsFor`, the whole producer × outcome table: a member's success is Payouts → Gateway, its failure the EXACT inverse of the
//       reservation requestPayout posts, every leg in the payout's currency; a loan / co-op / unidentified payout has NO legs, and its owner is
//       told on failure; NO outcome credits a user wallet whose debit is not identified;
//   (3) the executor and the webhook's settleProcessing post exactly the plan (L-1: AED stays AED; L-2: a loan failure posts nothing and tells
//       the owner) — and neither writes a leg by hand any more.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { uuidv7 } from '../core/database/uuid.util';
import { LedgerLeg } from '../core/wallet/wallet.port';
import { userMain, platform, PlatformAccount } from '../core/wallet/account-codes';
import { Payout, PayoutProps } from '../modules/payments/domain/payout.entity';
import { PayoutService } from '../modules/payments/services/payout.service';
import { RazorpayPayoutWebhookHandler } from '../modules/payments/events/handlers/razorpay-webhook.handler';
import { PaymentsPublisher } from '../modules/payments/events/payments.publisher';
import {
  producerOf, settlementLegsFor, ownerReplanPayload, PAYOUT_OWNER_REPLAN_EVENT, PayoutProducer, SettlementOutcome,
} from '../modules/payments/domain/payout-settlement';

const REPO = resolve(__dirname, '../../../..');
const read = (f: string) => readFileSync(resolve(REPO, f), 'utf8');
const code = (f: string) => read(f).split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
const SRC = {
  member: 'apps/api/src/modules/payments/services/payout.service.ts',
  loan: 'apps/api/src/modules/fintech/repositories/loan-disbursement.repository.ts',
  loanSvc: 'apps/api/src/modules/fintech/services/loan-disbursement.service.ts',
  coop: 'apps/api/src/modules/memberships/repositories/coop-payout.repository.ts',
  coopSvc: 'apps/api/src/modules/memberships/services/coop-payout.service.ts',
  webhook: 'apps/api/src/modules/payments/events/handlers/razorpay-webhook.handler.ts',
};

const base = (o: Partial<PayoutProps> = {}): PayoutProps => ({
  id: uuidv7(), tenantId: 't-f21', userId: uuidv7(), bankAccountId: 'b', purposeId: 'pp', referenceType: null, referenceId: null,
  amountMinor: 14900n, currencyCode: 'AED', status: 'processing', priority: 100, providerCode: 'razorpayx', gatewayPayoutId: 'gw-f21',
  idempotencyKey: 'x', failureCode: null, failureReason: null, ledgerTxnId: null, batchId: null, createdAt: new Date('2026-12-06T00:00:00Z'), ...o,
});
/** One row of each producer, exactly as that producer writes it. */
const member = (o: Partial<PayoutProps> = {}) => { const p = base(o); return { ...p, idempotencyKey: `payout:${p.id}`, ledgerTxnId: 'txn-reservation', ...o }; };
const loan = (o: Partial<PayoutProps> = {}) => { const run = uuidv7(); const app = uuidv7();
  return base({ currencyCode: 'INR', idempotencyKey: `loan-disb:${run}:${app}`, referenceType: 'loan_application', referenceId: app, ...o }); };
const coop = (o: Partial<PayoutProps> = {}) => { const run = uuidv7(); const p = base(o);
  return { ...p, idempotencyKey: `coop-run:${run}:${p.userId}`, referenceType: 'coop_payout_run', referenceId: run, ...o }; };
const unidentified = (o: Partial<PayoutProps> = {}) => base({ idempotencyKey: `f21:${uuidv7()}`, ledgerTxnId: 'txn-x', ...o });

/** The reservation requestPayout posts (its source is pinned below to carry exactly these two legs). */
const reservationOf = (p: PayoutProps): LedgerLeg[] => [
  { account: userMain(p.userId as string, p.currencyCode), amountMinor: -p.amountMinor },
  { account: platform(PlatformAccount.Payouts, p.currencyCode), amountMinor: p.amountMinor },
];
const net = (legs: LedgerLeg[]) => {
  const m = new Map<string, bigint>();
  for (const l of legs) { const k = JSON.stringify(l.account); m.set(k, (m.get(k) ?? 0n) + l.amountMinor); }
  return [...m.entries()].filter(([, v]) => v !== 0n);
};

describe('PC-56 FOLLOW-21 · (1) the producer, from durable columns only', () => {
  it('each producer\'s key shape is the one its own source writes (and only these three files INSERT payouts rows)', () => {
    expect(code(SRC.member)).toContain('idempotencyKey: `payout:${id}`, ledgerTxnId: txn.txnId');
    expect(code(SRC.loan)).toContain('`loan-disb:${p.runId}:${p.applicationId}`');
    expect(code(SRC.loan)).toMatch(/'loan_application', \$5/);
    expect(code(SRC.coop)).toContain('`coop-run:${p.runId}:${p.userId}`');
    expect(code(SRC.coop)).toMatch(/'coop_payout_run', \$6/);
  });
  it('the loan and co-op producers post NO reservation: neither the service nor the repository holds a wallet call', () => {
    for (const f of [SRC.loan, SRC.loanSvc, SRC.coop, SRC.coopSvc]) expect(code(f)).not.toMatch(/wallet|WALLET_SERVICE|\.post\(|ledger_/);
    expect(code(SRC.loan)).not.toMatch(/ledger_txn_id/);
    expect(code(SRC.coop)).not.toMatch(/ledger_txn_id/);
  });
  it.each([
    ['member', 'member_withdrawal', member],
    ['loan', 'loan_disbursement', loan],
    ['co-op', 'coop_run', coop],
    ['fixture', 'unidentified', unidentified],
  ] as const)('%s → %s', (_n, want, make) => { expect(producerOf(make())).toBe(want); });
  it('every cross-check must hold, otherwise `unidentified` (never a guess)', () => {
    const m = member();
    expect(producerOf({ ...m, ledgerTxnId: null })).toBe('unidentified');                     // no reservation txn recorded
    expect(producerOf({ ...m, idempotencyKey: `payout:${uuidv7()}` })).toBe('unidentified');   // another payout's key
    expect(producerOf({ ...m, idempotencyKey: `payout:legacy-${m.id}` })).toBe('unidentified');
    expect(producerOf({ ...m, userId: null })).toBe('unidentified');
    const l = loan();
    expect(producerOf({ ...l, referenceId: uuidv7() })).toBe('unidentified');
    expect(producerOf({ ...l, referenceType: 'coop_payout_run' })).toBe('unidentified');
    const c = coop();
    expect(producerOf({ ...c, userId: uuidv7() })).toBe('unidentified');
    expect(producerOf({ ...c, referenceId: uuidv7() })).toBe('unidentified');
  });
  it('reference_type ALONE never decides: a member withdrawal that names reference_type loan_application is still a member\'s (it was reserved)', () => {
    const m = member({ referenceType: 'loan_application' });
    expect(producerOf({ ...m, referenceId: m.id })).toBe('member_withdrawal');
    expect(producerOf(unidentified({ referenceType: 'loan_application', referenceId: uuidv7() }))).toBe('unidentified');
    expect(producerOf(unidentified({ referenceType: 'coop_payout_run' }))).toBe('unidentified');
  });
});

describe('PC-56 FOLLOW-21 · (2) settlementLegsFor — the producer × outcome table', () => {
  it('member, success: platform Payouts → Gateway, in the payout\'s currency, under payout-exec:<id>; nets the reservation to Gateway', () => {
    const p = member();
    const plan = settlementLegsFor(p, 'success');
    expect(plan).toEqual({ producer: 'member_withdrawal', idempotencyKey: `payout-exec:${p.id}`, ownerNotice: null, legs: [
      { account: platform(PlatformAccount.Payouts, 'AED'), amountMinor: -14900n }, { account: platform(PlatformAccount.Gateway, 'AED'), amountMinor: 14900n } ] });
    expect(net([...reservationOf(p), ...plan.legs])).toEqual([
      [JSON.stringify(userMain(p.userId as string, 'AED')), -14900n], [JSON.stringify(platform(PlatformAccount.Gateway, 'AED')), 14900n] ]);
  });
  it('member, failure: the EXACT inverse of its reservation, under payout-reverse:<id> — reservation + reversal nets to ZERO on every account', () => {
    const p = member();
    const plan = settlementLegsFor(p, 'failure');
    expect(plan.idempotencyKey).toBe(`payout-reverse:${p.id}`);
    expect(plan.ownerNotice).toBeNull();
    expect(plan.legs).toEqual([
      { account: platform(PlatformAccount.Payouts, 'AED'), amountMinor: -14900n }, { account: userMain(p.userId as string, 'AED'), amountMinor: 14900n } ]);
    expect(net([...reservationOf(p), ...plan.legs])).toEqual([]);
  });
  it.each(['INR', 'AED', 'JPY', 'USD'])('every leg carries the payout\'s currency (%s), for both outcomes', (cur) => {
    for (const o of ['success', 'failure'] as const) {
      const legs = settlementLegsFor(member({ currencyCode: cur }), o).legs;
      expect(legs).toHaveLength(2);
      expect(legs.every((l) => l.account.currencyCode === cur)).toBe(true);
      expect(legs.reduce((s, l) => s + l.amountMinor, 0n)).toBe(0n);
    }
  });
  it.each([
    ['loan', 'tenant_lending_desk', 'loan_disbursement', loan],
    ['co-op', 'coop_admin', 'coop_run', coop],
  ] as const)('%s: NO legs on either outcome (nothing was reserved); on failure its owner (%s) is told', (_n, owner, producer, make) => {
    const p = make();
    expect(settlementLegsFor(p, 'success')).toEqual({ producer, idempotencyKey: `payout-exec:${p.id}`, legs: [], ownerNotice: null });
    expect(settlementLegsFor(p, 'failure')).toEqual({ producer, idempotencyKey: `payout-reverse:${p.id}`, legs: [], ownerNotice: { owner } });
  });
  it('unidentified: NO legs on either outcome, platform ops told on both', () => {
    const p = unidentified();
    for (const o of ['success', 'failure'] as const) expect(settlementLegsFor(p, o)).toMatchObject({ producer: 'unidentified', legs: [], ownerNotice: { owner: 'platform_ops' } });
  });
  it('THE CARDINAL RULE, over every producer × outcome: a user wallet is credited ONLY by a member\'s failure, and only that member\'s debited wallet', () => {
    const rows: Array<[PayoutProducer, PayoutProps]> = [['member_withdrawal', member()], ['loan_disbursement', loan()], ['coop_run', coop()], ['unidentified', unidentified()],
      ['unidentified', { ...member(), ledgerTxnId: null }], ['unidentified', { ...member(), idempotencyKey: 'payout:not-this-row' }]];
    for (const [want, p] of rows) {
      for (const o of ['success', 'failure'] as SettlementOutcome[]) {
        const plan = settlementLegsFor(p, o);
        expect(plan.producer).toBe(want);
        const userCredits = plan.legs.filter((l) => l.account.kind === 'user' && l.amountMinor > 0n);
        if (want === 'member_withdrawal' && o === 'failure') expect(userCredits).toEqual([{ account: userMain(p.userId as string, p.currencyCode), amountMinor: p.amountMinor }]);
        else expect(userCredits).toEqual([]);
        if (plan.legs.length > 0) expect(plan.legs.length).toBeGreaterThanOrEqual(2);
      }
    }
  });
  it('the owner notice carries ids and codes only (no amount, no account)', () => {
    const p = loan();
    const pl = ownerReplanPayload(p, settlementLegsFor(p, 'failure'), { outcome: 'failure', failureCode: 'gateway_failed', via: 'webhook' });
    expect(pl).toEqual({ v: 1, payoutId: p.id, producer: 'loan_disbursement', owner: 'tenant_lending_desk', outcome: 'failure', failureCode: 'gateway_failed',
      referenceType: 'loan_application', referenceId: p.referenceId, walletLegs: 0, via: 'webhook',
      recipientUserIds: [] });   // PC-56 FOLLOW-22 N-1: the people travel in the payload (resolved by the settle path; none passed here)
  });
});

// ---- (3) the two callers post exactly the plan --------------------------------------------------------------------------------------
function executor(p: Payout, gw: { status: 'success' | 'failed'; failureCode?: string }, gate = { verified: true, active: true }) {
  const tx = { query: jest.fn(async () => ({ rows: [] })) };   // PC-56 FOLLOW-22 N-1: the owner notice resolves its people on this client
  const uow = { run: jest.fn((_t: string, fn: (tx: unknown) => unknown) => fn(tx)) };
  const outbox = { write: jest.fn(async () => undefined) };
  const wallet = { post: jest.fn(async () => ({ txnId: 'txn1', alreadyApplied: false })) };
  const gateway = { createPayout: jest.fn(async () => ({ gatewayPayoutId: 'gw1', ...gw })) };
  const audit = { write: jest.fn(async () => undefined) };
  const repo = { getForUpdate: jest.fn(async () => p), destinationGate: jest.fn(async () => gate), fundAccountRef: jest.fn(async () => 'fa_1'),
    bankLast4: jest.fn(async () => '1234'), update: jest.fn(async () => undefined) };
  const svc = new PayoutService(uow as never, outbox as never, { remember: jest.fn() } as never, { observe: jest.fn(), inc: jest.fn() } as never,
    wallet as never, gateway as never, audit as never, repo as never);
  return { svc, wallet, outbox, audit, repo };
}
function settler() {
  const tx = { query: jest.fn(async () => ({ rows: [] })) };   // PC-56 FOLLOW-22 N-1: the owner notice resolves its people on this client
  const outbox = { write: jest.fn(async () => undefined) };
  const wallet = { post: jest.fn(async () => ({ txnId: 'txn1', alreadyApplied: false })) };
  const audit = { write: jest.fn(async () => undefined) };
  const repo = { update: jest.fn(async () => undefined) };
  const h = new RazorpayPayoutWebhookHandler({} as never, {} as never, {} as never, wallet as never, audit as never, repo as never, new PaymentsPublisher(outbox as never), {} as never);
  return { h, tx, wallet, outbox, audit, repo };
}
const events = (outbox: { write: jest.Mock }) => outbox.write.mock.calls.map((c) => (c as any[])[1].eventType);

describe('PC-56 FOLLOW-21 · (3) the executor and settleProcessing post exactly settlementLegsFor', () => {
  it.each([['success', 'success'], ['failed', 'failure']] as const)('executor, member AED, gateway %s → one wallet call, the plan\'s legs and key', async (st, o) => {
    const props = member();
    const e = executor(Payout.rehydrate(props), { status: st });
    await e.svc.execute('t-f21', props.id);
    const plan = settlementLegsFor(props, o);
    expect(e.wallet.post).toHaveBeenCalledTimes(1);
    expect(e.wallet.post).toHaveBeenCalledWith(expect.anything(), { tenantId: 't-f21', txnType: 'payout', idempotencyKey: plan.idempotencyKey,
      referenceType: 'payout', referenceId: props.id, initiatedBy: 'system', legs: plan.legs });
    expect(events(e.outbox)).not.toContain(PAYOUT_OWNER_REPLAN_EVENT);
  });
  it.each([
    ['loan', 'tenant_lending_desk', loan], ['co-op', 'coop_admin', coop],
  ] as const)('executor, %s, gateway failed → NO wallet call, the payout still fails → reversed, payout_failed + the owner notice (%s)', async (_n, owner, make) => {
    const props = make();
    const e = executor(Payout.rehydrate(props), { status: 'failed', failureCode: 'invalid_account' });
    expect(await e.svc.execute('t-f21', props.id)).toEqual({ payoutId: props.id, status: 'reversed' });
    expect(e.wallet.post).not.toHaveBeenCalled();
    expect(events(e.outbox)).toEqual([PAYOUT_OWNER_REPLAN_EVENT, 'payments.payout_failed']);
    expect((e.outbox.write.mock.calls[0] as any[])[1].payload).toMatchObject({ payoutId: props.id, owner, outcome: 'failure', failureCode: 'invalid_account', walletLegs: 0, via: 'executor' });
  });
  it('executor, loan, destination refused under the lock → NO wallet call, the owner is told', async () => {
    const props = loan();
    const e = executor(Payout.rehydrate(props), { status: 'success' }, { verified: false, active: true });
    expect(await e.svc.execute('t-f21', props.id)).toMatchObject({ status: 'reversed', refusedReason: 'not_verified' });
    expect(e.wallet.post).not.toHaveBeenCalled();
    expect(events(e.outbox)).toEqual([PAYOUT_OWNER_REPLAN_EVENT, 'payments.payout_failed']);
  });
  it('executor, co-op, gateway success → NO wallet call (nothing was reserved), success, no owner notice', async () => {
    const props = coop();
    const e = executor(Payout.rehydrate(props), { status: 'success' });
    expect(await e.svc.execute('t-f21', props.id)).toEqual({ payoutId: props.id, status: 'success' });
    expect(e.wallet.post).not.toHaveBeenCalled();
    expect(events(e.outbox)).toEqual(['payments.payout_succeeded']);
  });
  it.each([['processed', 'success'], ['failed', 'failure'], ['reversed', 'failure']] as const)('settleProcessing, member AED, %s → every leg in AED (L-1)', async (oc, o) => {
    const props = member(); const s = settler();
    await s.h.settleProcessing(s.tx as never, 't-f21', Payout.rehydrate(props), oc, oc === 'processed' ? null : 'x', 'webhook');
    expect(s.wallet.post).toHaveBeenCalledTimes(1);
    const posted = (s.wallet.post.mock.calls[0] as any[])[1];
    expect(posted.legs).toEqual(settlementLegsFor(props, o).legs);
    expect(posted.legs.map((l: LedgerLeg) => l.account.currencyCode)).toEqual(['AED', 'AED']);
    expect(posted.idempotencyKey).toBe(settlementLegsFor(props, o).idempotencyKey);
  });
  it.each([['loan', loan], ['co-op', coop]] as const)('settleProcessing, %s, failed → NO wallet call; reversed; payout_failed, the reversal audit and the owner notice (via)', async (_n, make) => {
    for (const via of ['webhook', 'reconciliation'] as const) {
      const props = make(); const s = settler(); const p = Payout.rehydrate(props);
      await s.h.settleProcessing(s.tx as never, 't-f21', p, 'failed', 'rejected', via);
      expect(s.wallet.post).not.toHaveBeenCalled();
      expect(p.status).toBe('reversed');
      expect(events(s.outbox)).toEqual(['payments.payout_failed', PAYOUT_OWNER_REPLAN_EVENT]);
      expect((s.outbox.write.mock.calls[1] as any[])[1].payload).toMatchObject({ via, walletLegs: 0, failureCode: 'rejected' });
      expect(s.audit.write).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ action: 'payout.reversed' }));
    }
  });
  it('no settle path writes a leg by hand: neither file builds userMain / Payouts / Gateway legs outside requestPayout\'s reservation', () => {
    const svc = code(SRC.member);
    const execBody = svc.slice(svc.indexOf('async execute('), svc.indexOf('async getById('));
    expect(execBody).not.toMatch(/userMain\(|PlatformAccount\.|legs: \[/);
    expect((execBody.match(/settleLegs\(tx, tenantId, v, '(success|failure)'/g) ?? []).length).toBe(3);
    expect(execBody).toContain('settlementLegsFor(v, outcome)');
    const hook = code(SRC.webhook);
    expect(hook).not.toMatch(/userMain|PlatformAccount|legs: \[/);
    expect(hook).toContain('settlementLegsFor(v, settleOutcome)');
  });
});
