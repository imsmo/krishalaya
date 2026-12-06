// src/__tests__/follow22-owner-notice.spec.ts · PC-56 FOLLOW-22 — A FAILED LOAN OR CO-OP PAYOUT REACHES ITS OWNER AND READS TRUTHFULLY (unit).
//
// MONEY-ADJACENT (Law 9): words only. Pins, with no database and no network:
//   (1) N-1 · who is told: a loan → the tenant's holders of `payout.approve`; a co-op run → its `tenant_admin`s; an unidentified payout → no
//       tenant member, and the FOLLOW-19-shaped ops audit row; a member's withdrawal → nobody (no owner notice at all). Both settle paths
//       (the executor and settleProcessing) put the resolved people in the payload;
//   (2) N-1 · the map row routes only a tenant owner kind; the fan-out drops an unidentified payout's event; the recipient query names the
//       tenant in every branch (not only RLS);
//   (3) N-1 · 0277 + seed core/0007: the catalogue row, push + in-app × en / hi / gu, the two copies byte-identical, no variable, no amount;
//   (4) N-2 · the truthful word: `reversed` only for a member's withdrawal; a loan / co-op / unidentified failure reads `not_paid`; the
//       payee DTO and the organisation's console carry it.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { uuidv7 } from '../core/database/uuid.util';
import { Payout, PayoutProps } from '../modules/payments/domain/payout.entity';
import { PayoutService } from '../modules/payments/services/payout.service';
import { RazorpayPayoutWebhookHandler } from '../modules/payments/events/handlers/razorpay-webhook.handler';
import { PaymentsPublisher } from '../modules/payments/events/payments.publisher';
import { PayoutConsoleReadModel } from '../modules/payments/read-models/payout-console.read-model';
import { emitOwnerReplan } from '../modules/payments/services/payout-owner-notice';
import {
  settlementLegsFor, payoutDisplay, OWNER_RECIPIENTS, PAYOUT_OWNER_REPLAN_EVENT, PAYOUT_OWNER_REPLAN_OPS_AUDIT, SettlementOutcome,
} from '../modules/payments/domain/payout-settlement';
import { NOTIFICATION_EVENT_MAP } from '../modules/communication/events/notification-event-map';
import { DomainEventFanoutHandler } from '../modules/communication/events/handlers/domain-event-fanout.handler';

const REPO = resolve(__dirname, '../../../..');
const read = (f: string) => readFileSync(resolve(REPO, f), 'utf8');
const M0277 = read('db/migrations/0277_follow22_payout_owner_replan_notice.sql');
const SQL0277 = M0277.split('\n').filter((l) => !l.trimStart().startsWith('--')).join('\n');
const SEED = read('db/seeds/core/0007_notification_events_templates.sql');
const BACKFILL = SEED.indexOf('-- NOTE (TENANT-6d-1): the block above sits BEFORE this backfill on purpose.');
const RECIP_SRC = read('apps/api/src/modules/payments/repositories/payout-owner-recipients.repository.ts');

const base = (o: Partial<PayoutProps> = {}): PayoutProps => ({
  id: uuidv7(), tenantId: 't-f22', userId: uuidv7(), bankAccountId: 'b', purposeId: 'pp', referenceType: null, referenceId: null,
  amountMinor: 14900n, currencyCode: 'INR', status: 'processing', priority: 100, providerCode: 'razorpayx', gatewayPayoutId: 'gw-f22',
  idempotencyKey: 'x', failureCode: null, failureReason: null, ledgerTxnId: null, batchId: null, createdAt: new Date('2026-12-06T00:00:00Z'), ...o,
});
const member = (o: Partial<PayoutProps> = {}) => { const p = base(o); return { ...p, idempotencyKey: `payout:${p.id}`, ledgerTxnId: 'txn-reservation', ...o }; };
const loan = (o: Partial<PayoutProps> = {}) => { const run = uuidv7(); const app = uuidv7();
  return base({ idempotencyKey: `loan-disb:${run}:${app}`, referenceType: 'loan_application', referenceId: app, ...o }); };
const coop = (o: Partial<PayoutProps> = {}) => { const run = uuidv7(); const p = base(o);
  return { ...p, idempotencyKey: `coop-run:${run}:${p.userId}`, referenceType: 'coop_payout_run', referenceId: run, ...o }; };
const unidentified = (o: Partial<PayoutProps> = {}) => base({ idempotencyKey: `f22:${uuidv7()}`, ledgerTxnId: 'txn-x', ...o });

const deps = (people: string[] = ['u-a', 'u-b']) => ({
  recipients: jest.fn(async () => people),
  audit: { write: jest.fn(async () => undefined) },
});
/** A tx whose one query is the recipient read: answers `people` as rows. */
const txWith = (people: string[]) => ({ query: jest.fn(async () => ({ rows: people.map((user_id) => ({ user_id })) })) });

describe('PC-56 FOLLOW-22 · (1) N-1 · who is told', () => {
  it('the rule per owner: loan → holders of payout.approve (FOLLOW-23 N-1: OR loan.manage); co-op → tenant_admin; platform ops → nobody in the tenant', () => {
    expect(OWNER_RECIPIENTS).toEqual({
      tenant_lending_desk: { kind: 'permission', codes: ['payout.approve', 'loan.manage'] },
      coop_admin: { kind: 'role', code: 'tenant_admin' },
      platform_ops: null,
    });
  });
  it.each([
    ['loan', loan, { kind: 'permission', codes: ['payout.approve', 'loan.manage'] }, 'tenant_lending_desk'],
    ['co-op', coop, { kind: 'role', code: 'tenant_admin' }, 'coop_admin'],
  ] as const)('%s failure → the people are resolved in the settling tx and travel in the payload; no ops audit', async (_n, make, rule, owner) => {
    const p = make(); const d = deps(); const writes: Record<string, unknown>[] = []; const tx = { query: jest.fn() };
    await emitOwnerReplan(d, tx as never, 't-f22', p, settlementLegsFor(p, 'failure'), { outcome: 'failure', failureCode: 'rejected', via: 'webhook' },
      async (payload) => { writes.push(payload); });
    expect(d.recipients).toHaveBeenCalledWith(tx, 't-f22', rule);
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject({ payoutId: p.id, owner, outcome: 'failure', walletLegs: 0, via: 'webhook', recipientUserIds: ['u-a', 'u-b'] });
    expect(d.audit.write).not.toHaveBeenCalled();
  });
  it.each(['success', 'failure'] as const)('unidentified %s → NO tenant member is resolved or named; ONE ops audit row (actor system, no amount)', async (o) => {
    const p = unidentified(); const d = deps(); const writes: Record<string, unknown>[] = [];
    await emitOwnerReplan(d, {} as never, 't-f22', p, settlementLegsFor(p, o), { outcome: o, failureCode: o === 'failure' ? 'x' : null, via: 'reconciliation' },
      async (payload) => { writes.push(payload); });
    expect(d.recipients).not.toHaveBeenCalled();
    expect(writes).toEqual([expect.objectContaining({ owner: 'platform_ops', recipientUserIds: [] })]);
    expect(d.audit.write).toHaveBeenCalledTimes(1);
    const row = (d.audit.write.mock.calls[0] as any[])[1];
    expect(row).toEqual({ tenantId: 't-f22', actorUserId: 'system', action: PAYOUT_OWNER_REPLAN_OPS_AUDIT, entityType: 'payout', entityId: p.id,
      newValue: { producer: 'unidentified', outcome: o, failureCode: o === 'failure' ? 'x' : null, via: 'reconciliation' }, ip: null });
    expect(JSON.stringify(row)).not.toMatch(/amount/i);
  });
  it.each(['success', 'failure'] as const)('a member withdrawal (%s) → no owner notice, nobody resolved, no audit', async (o) => {
    const p = member(); const d = deps(); const write = jest.fn();
    await emitOwnerReplan(d, {} as never, 't-f22', p, settlementLegsFor(p, o), { outcome: o, failureCode: null, via: 'executor' }, write);
    expect(write).not.toHaveBeenCalled(); expect(d.recipients).not.toHaveBeenCalled(); expect(d.audit.write).not.toHaveBeenCalled();
  });

  // ---- the two settle paths ----
  function executor(p: Payout, gw: { status: 'success' | 'failed'; failureCode?: string }) {
    const tx = txWith(['u-desk']);
    const uow = { run: jest.fn((_t: string, fn: (tx: unknown) => unknown) => fn(tx)) };
    const outbox = { write: jest.fn(async () => undefined) };
    const wallet = { post: jest.fn(async () => ({ txnId: 'txn1', alreadyApplied: false })) };
    const audit = { write: jest.fn(async () => undefined) };
    const repo = { getForUpdate: jest.fn(async () => p), destinationGate: jest.fn(async () => ({ verified: true, active: true })), fundAccountRef: jest.fn(async () => 'fa_1'),
      bankLast4: jest.fn(async () => '1234'), update: jest.fn(async () => undefined) };
    const svc = new PayoutService(uow as never, outbox as never, { remember: jest.fn() } as never, { observe: jest.fn(), inc: jest.fn() } as never,
      wallet as never, { createPayout: jest.fn(async () => ({ gatewayPayoutId: 'gw1', ...gw })) } as never, audit as never, repo as never);
    return { svc, outbox, audit, repo, tx };
  }
  const notices = (outbox: { write: jest.Mock }) => outbox.write.mock.calls.map((c) => (c as any[])[1]).filter((e) => e.eventType === PAYOUT_OWNER_REPLAN_EVENT);
  it('the executor: a loan\'s gateway failure → one owner notice naming the resolved people', async () => {
    const props = loan(); const e = executor(Payout.rehydrate(props), { status: 'failed', failureCode: 'invalid_account' });
    await e.svc.execute('t-f22', props.id);
    // the one recipient read: the permission rule, this tenant, `payout.approve` (FOLLOW-23 N-1: and `loan.manage`)
    expect(e.tx.query).toHaveBeenCalledTimes(1);
    expect((e.tx.query.mock.calls[0] as any[])[1].slice(0, 2)).toEqual(['t-f22', ['payout.approve', 'loan.manage']]);
    expect(notices(e.outbox).map((n) => n.payload.recipientUserIds)).toEqual([['u-desk']]);
  });
  it('the executor: a member\'s gateway failure → no owner notice and nobody resolved (its money went back to the member)', async () => {
    const props = member(); const e = executor(Payout.rehydrate(props), { status: 'failed', failureCode: 'invalid_account' });
    await e.svc.execute('t-f22', props.id);
    expect(notices(e.outbox)).toEqual([]);
    expect(e.tx.query).not.toHaveBeenCalled();
  });
  it.each(['webhook', 'reconciliation'] as const)('settleProcessing (%s): a co-op failure → the co-op\'s admins in the payload; unidentified → [] + ops audit', async (via) => {
    for (const [make, people, ops] of [[coop, ['u-admin'], false], [unidentified, [], true]] as const) {
      const props = make(); const outbox = { write: jest.fn(async () => undefined) }; const audit = { write: jest.fn(async () => undefined) };
      const repo = { update: jest.fn(async () => undefined) }; const tx = txWith(['u-admin']);
      const h = new RazorpayPayoutWebhookHandler({} as never, {} as never, {} as never, { post: jest.fn() } as never, audit as never, repo as never, new PaymentsPublisher(outbox as never), {} as never);
      await h.settleProcessing(tx as never, 't-f22', Payout.rehydrate(props), 'failed', 'rejected', via);
      expect(notices(outbox).map((n) => n.payload.recipientUserIds)).toEqual([people]);
      expect(audit.write.mock.calls.some((c) => (c as any[])[1].action === PAYOUT_OWNER_REPLAN_OPS_AUDIT)).toBe(ops);
    }
  });
});

describe('PC-56 FOLLOW-22 · (2) N-1 · the map row and the recipient query', () => {
  const row = NOTIFICATION_EVENT_MAP.find((r) => r.outboxType === PAYOUT_OWNER_REPLAN_EVENT);
  it('payments.payout_owner_replan → payout.owner_replan, recipients from `recipientUserIds`, only for a tenant owner kind', () => {
    expect(row).toEqual({ outboxType: 'payments.payout_owner_replan', eventCode: 'payout.owner_replan', recipientKeys: ['recipientUserIds'],
      onlyWhen: { key: 'owner', values: ['tenant_lending_desk', 'coop_admin'] } });
  });
  it.each([
    ['tenant_lending_desk', ['u1', 'u2'], 1], ['coop_admin', ['u3'], 1], ['platform_ops', ['u-should-never'], 0], ['coop_admin', [], 0],
  ] as const)('fan-out: owner %s with %j → %i fan-out call(s)', async (owner, people, calls) => {
    const service = { fanout: jest.fn(async () => undefined) };
    await new DomainEventFanoutHandler(row!, service as never).handle({ id: 'evt-1', tenantId: 't', payload: { owner, recipientUserIds: people } } as never, {} as never);
    expect(service.fanout).toHaveBeenCalledTimes(calls);
    if (calls) expect(service.fanout).toHaveBeenCalledWith({}, expect.objectContaining({ eventCode: 'payout.owner_replan', recipients: [...people], tenantId: 't' }));
  });
  it('the recipient query names the tenant in every branch (right on its own, not only because RLS is on) and drops suspended members', () => {
    const body = RECIP_SRC.slice(RECIP_SRC.indexOf('export async function ownerReplanRecipients('));
    expect(body.match(/utr\.tenant_id = \$1/g)?.length).toBe(2);           // the role branch and the permission branch's live roles
    expect(body).toContain('d.tenant_id = $1');                             // the desk
    expect(body).toContain('dm.tenant_id = $1');                            // the desk seat
    expect(body.match(/memberSuspendedSql\('\$1'/g)?.length).toBe(2);
    expect(body).toMatch(/EXCEPT\s+SELECT user_id, code FROM denies/);   // FOLLOW-23 N-1: a deny is subtracted per (user, permission)
    expect(body).toContain('spo.revoked_at IS NULL AND (spo.expires_at IS NULL OR spo.expires_at > now())');
    expect(body).toContain('LIMIT $4');
  });
});

describe('PC-56 FOLLOW-22 · (3) N-1 · 0277 and seed core/0007: the words, in en / hi / gu', () => {
  const rowsOf = (sql: string) => sql.split('\n').filter((l) => l.startsWith(" ('payout.owner_replan','"));
  it('0277 catalogues payout.owner_replan (important, push + in-app, opt-out allowed) and the seed carries the same row', () => {
    const cat = /\('payout\.owner_replan',\s*'[^']+',\s*'important',\s*'\["push","inapp"\]',\s*true,\s*false\)/;
    expect(SQL0277).toMatch(cat);
    // FOLLOW-23 N-2 (0278, F22-7): the notice can no longer be muted, and the seed's row says so (the only difference: opt-out false)
    expect(SEED.slice(0, BACKFILL)).toMatch(new RegExp(cat.source.replace('true,', 'false,')));
  });
  it('push + in-app × en / hi / gu, each active, in 0277 AND above the seed\'s backfill — byte-identical', () => {
    const m = rowsOf(M0277); const s = rowsOf(SEED.slice(0, BACKFILL));
    const keys = (rows: string[]) => rows.map((l) => { const x = /^ \('payout\.owner_replan','(push|inapp)','([a-z]{2})',NULL,'[^']+','[^']+',NULL,true\),?$/.exec(l); return x ? `${x[1]}/${x[2]}` : 'UNPARSED'; }).sort();
    const want = ['inapp/en', 'inapp/gu', 'inapp/hi', 'push/en', 'push/gu', 'push/hi'];
    expect(keys(m)).toEqual(want);
    expect(keys(s)).toEqual(want);
    expect(s.map((l) => l.replace(/,$/, ''))).toEqual(m.map((l) => l.replace(/,$/, '')));
  });
  it('the copy says what the brief says and carries no variable, no amount, no bank detail, no name', () => {
    const en = rowsOf(M0277).find((l) => l.includes("'push','en'")) as string;
    expect(en).toMatch(/a payee could not be completed/); expect(en).toMatch(/No money has left your account/); expect(en).toMatch(/planned again/);
    for (const l of rowsOf(M0277)) { expect(l).not.toMatch(/\{\{|₹|INR|IFSC|UPI|\d/); expect(l).not.toMatch(/refund|revers/i); }
  });
  it('0277 makes the six servable and self-checks them; it grants nothing and adds no flag', () => {
    expect(SQL0277).toMatch(/INSERT INTO notification_template_versions/);
    expect(SQL0277).toMatch(/SET serving_version_id = v\.id/);
    expect(SQL0277).toContain("ARRAY['inapp/en', 'inapp/gu', 'inapp/hi', 'push/en', 'push/gu', 'push/hi']");
    expect(SQL0277).not.toMatch(/\bGRANT\b|\bREVOKE\b|feature_flags|ALTER TABLE|CREATE (OR REPLACE )?FUNCTION|CREATE TRIGGER/i);
  });
});

describe('PC-56 FOLLOW-22 · (4) N-2 · the truthful word', () => {
  const st = (p: PayoutProps, status: string) => payoutDisplay({ ...p, status });
  it('a failed loan / co-op / unidentified payout (reversed, no wallet leg) reads not_paid — never reversed; no money returned', () => {
    for (const make of [loan, coop, unidentified]) expect(st(make(), 'reversed')).toEqual({ displayStatus: 'not_paid', moneyReturned: false });
  });
  it('a member\'s reversed withdrawal keeps its word — its money really went back', () => {
    expect(st(member(), 'reversed')).toEqual({ displayStatus: 'reversed', moneyReturned: true });
  });
  it('every other status is itself, for every producer', () => {
    for (const make of [member, loan, coop, unidentified]) for (const s of ['queued', 'processing', 'success', 'failed', 'cancelled']) {
      expect(st(make(), s)).toEqual({ displayStatus: s, moneyReturned: false });
    }
  });
  it('a member-shaped key WITHOUT its reservation txn is not trusted as a member (fail-safe: not_paid, never "money returned")', () => {
    expect(st(member({ ledgerTxnId: null }), 'reversed')).toEqual({ displayStatus: 'not_paid', moneyReturned: false });
  });

  const outcomes: SettlementOutcome[] = ['failure'];
  it.each(outcomes)('the payee DTO (GET /v1/payouts): a loan %s → not_paid; a member %s → reversed (status field unchanged)', async () => {
    const l = Payout.rehydrate({ ...loan(), status: 'reversed' }); const m = Payout.rehydrate({ ...member(), status: 'reversed' });
    const repo = { failureReasonLabels: jest.fn(async () => new Map()), listForUser: jest.fn(async () => [l, m]) };
    const svc = new PayoutService({} as never, {} as never, {} as never, {} as never, {} as never, {} as never, {} as never, repo as never);
    const out = await svc.list('t-f22', 'u', { limit: 10 });
    expect(out.items.map((i) => [i.status, i.displayStatus, i.moneyReturned])).toEqual([['reversed', 'not_paid', false], ['reversed', 'reversed', true]]);
  });
  it('the organisation\'s console (queue rows): a co-op failure → not_paid; a member failure → reversed', async () => {
    const c = coop(); const m = member();
    const row = (p: PayoutProps) => ({ id: p.id, userId: p.userId, purposeCode: 'dividend', referenceType: p.referenceType, referenceId: p.referenceId,
      amountMinor: '1', currencyCode: 'INR', status: 'reversed', priority: 100, failureCode: 'x', failureReason: null, autoAttempts: 0, nextRetryAt: null,
      bankLast4: null, bankVerified: true, payeeName: null, payeePhone: null, batchId: null, createdAt: new Date(), idempotencyKey: p.idempotencyKey, ledgerTxnId: p.ledgerTxnId });
    const repo = { listTenantPayouts: jest.fn(async () => [row(c), row(m)]), countsByStatus: jest.fn(async () => ({})) };
    const rm = new PayoutConsoleReadModel(repo as never, {} as never);
    const page = await rm.queue('t-f22', { limit: 10 });
    expect(page.items.map((i) => [i.status, i.displayStatus, i.moneyReturned])).toEqual([['reversed', 'not_paid', false], ['reversed', 'reversed', true]]);
  });
});
